const normalizeQuery = (query) => String(query).replace(/\s+/g, " ").trim();

export const createFakeD1 = () => {
  const shellGames = new Map();
  const shellInvites = new Map();
  const shellEvents = new Map();
  const receipts = new Map();
  const archive = new Map(), checkpoints = new Map(), notes = new Map(), attempts = new Map();
  const payloads = new Map();
  let lastBatchSize = 0;
  const tombstones = new Map();
  const executors = new WeakMap();
  let batchFailureIndex = null;
  let loseBatchResponse = false;
  const nextGameReadOverrideById = new Map();
  let selectGameByIdCount = 0;
  const writes = [];
  const reads = [];

  const hasSmokeIdentity = (game) =>
    game?.player1?.identityId === "smoke-player" ||
    game?.player2?.identityId === "smoke-player" ||
    (Array.isArray(game?.viewers) && game.viewers.some((viewer) => viewer?.identityId === "smoke-player")) ||
    (Array.isArray(game?.pendingJoinRequests) &&
      game.pendingJoinRequests.some((request) => request?.identityId === "smoke-player"));

  const toStoredRow = ({ gameId, createdAt, updatedAt, latestActivityAt, player1IdentityId, player2IdentityId, hasSmoke, stateJson, eventSeq }) => {
    const parsed = typeof stateJson === "string" ? JSON.parse(stateJson) : null;
    return {
      game_id: gameId,
      created_at: createdAt,
      updated_at: updatedAt,
      latest_activity_at: latestActivityAt,
      player1_identity_id: player1IdentityId ?? parsed?.player1?.identityId ?? null,
      player2_identity_id: player2IdentityId ?? parsed?.player2?.identityId ?? null,
      has_smoke_identity: typeof hasSmoke === "number" ? hasSmoke : hasSmokeIdentity(parsed) ? 1 : 0,
      state_json: stateJson,
      event_seq: eventSeq,
      gameplay_revision: parsed?.gameplayRevision ?? 0,
      ownership_mode: parsed?.ownershipMode === "account_v1" ? "account_v1" : "legacy_guest",
    };
  };

  const sortRows = (rows) =>
    rows.sort((left, right) => {
      if (left.latest_activity_at !== right.latest_activity_at) {
        return right.latest_activity_at.localeCompare(left.latest_activity_at);
      }
      return right.created_at.localeCompare(left.created_at);
    });

  const filterRowsForHomeQuery = (normalized, params) => {
    let rows = [...shellGames.values()];
    if (normalized.includes("WHERE has_smoke_identity = 1")) {
      return rows.filter((row) => row.has_smoke_identity === 1);
    }
    const identityId = params[0];
    const ownership = normalized.includes("ownership_mode = 'account_v1'") ? "account_v1" : "legacy_guest";
    rows = rows.filter((row) => row.has_smoke_identity === 0 && row.ownership_mode === ownership);
    const status = (row) => JSON.parse(row.state_json).board?.state?.outcome?.status ?? row.outcome_status ?? "ongoing";
    const owned = (row) => row.player1_identity_id === identityId || row.player2_identity_id === identityId;
    if (normalized.includes("outcome_status IN") && !normalized.includes("player1_identity_id IS NOT ?1"))
      return rows.filter((row) => owned(row) && ['p1_win','p2_win','draw'].includes(status(row)));
    if (normalized.includes("outcome_status = 'ongoing'") && !normalized.includes("player1_identity_id IS NOT ?1"))
      return rows.filter((row) => owned(row) && status(row) === "ongoing");
    if (normalized.includes("player1_identity_id IS NOT ?1"))
      return rows.filter((row) => !owned(row) || (status(row) !== "ongoing" && !['p1_win','p2_win','draw'].includes(status(row))));
    return rows;
  };

  const prepare = (query) => {
    const normalized = normalizeQuery(query);
    let params = [];

    const statement = {
      bind(...values) {
        params = values;
        return statement;
      },
      executeRun() {
        writes.push({ query: normalized, params: [...params] });

        if (normalized.startsWith("INSERT INTO account_transaction_guards") && normalized.includes("FROM live_games WHERE game_id=?2 AND event_seq=?3")) {
          const [, gameId, eventSeq, revision, ownership] = params;
          const row = shellGames.get(gameId);
          const actualOwnership = row?.ownership_mode ?? (row ? JSON.parse(row.state_json).ownershipMode : null) ?? "legacy_guest";
          if (!row || row.event_seq !== eventSeq || row.gameplay_revision !== revision || actualOwnership !== ownership) throw Error("CHECK constraint failed: valid = 1");
          return { success: true };
        }
        if (normalized.startsWith("DELETE FROM account_transaction_guards WHERE guard_id=?1")) return { success: true };
        if (normalized === "UPDATE live_games SET commit_base_event_seq=NULL WHERE game_id=?1") {
          const row = shellGames.get(params[0]);
          if (row) row.commit_base_event_seq = null;
          return { success: true };
        }

        if (normalized.startsWith('INSERT INTO live_decision_archive')) {
          const [game_id, decision_id, event_seq, event_ordinal, gameplay_revision, payload_json] = params, key = JSON.stringify([game_id, decision_id]);
          if (archive.has(key)) throw new Error('UNIQUE constraint failed: live_decision_archive');
          archive.set(key, { game_id, decision_id, event_seq, event_ordinal, gameplay_revision, payload_json }); return { success: true };
        }
        if (normalized.startsWith('INSERT INTO live_position_checkpoints')) {
          const [game_id, gameplay_revision, state_json] = params, key = JSON.stringify([game_id, gameplay_revision]);
          if (checkpoints.has(key)) throw new Error('UNIQUE constraint failed: live_position_checkpoints');
          checkpoints.set(key, { game_id, gameplay_revision, state_json }); return { success: true };
        }
        if (normalized.startsWith('INSERT INTO live_decision_notes')) { const [game_id, account_id, decision_id, note_json] = params; notes.set(JSON.stringify(params.slice(0,3)), { game_id, account_id, decision_id, note_json }); return { success: true }; }
        if (normalized.startsWith('DELETE FROM live_decision_notes')) { notes.delete(JSON.stringify(params)); return { success: true }; }
        if (normalized.startsWith('INSERT INTO live_decision_attempts')) {
          const [game_id, account_id, attempt_id, kind, payload_json] = params, key = JSON.stringify(params.slice(0,3));
          if (attempts.has(key)) throw new Error('UNIQUE constraint failed: live_decision_attempts');
          attempts.set(key, { sequence: attempts.size + 1, game_id, account_id, attempt_id, kind, payload_json }); return { success: true };
        }
        if (normalized.includes("INSERT INTO live_games")) {
          const [gameId, createdAt, updatedAt, latestActivityAt, player1IdentityId, player2IdentityId, hasSmoke, stateJson, eventSeq = 0, gameplayRevision = 0, commitBaseEventSeq = null] =
            params;
          const old = shellGames.get(gameId);
          if (!old && commitBaseEventSeq !== null && commitBaseEventSeq !== 0) throw new Error("missing_game_revision");
          if (old && commitBaseEventSeq !== null && (commitBaseEventSeq !== old.event_seq || eventSeq <= old.event_seq || gameplayRevision < (old.gameplay_revision ?? 0))) throw new Error("stale_game_revision");
          shellGames.set(
            gameId,
            toStoredRow({
              gameId,
              createdAt,
              updatedAt,
              latestActivityAt,
              player1IdentityId,
              player2IdentityId,
              hasSmoke,
              stateJson,
              eventSeq,
            }),
          );
          Object.assign(shellGames.get(gameId), { gameplay_revision: gameplayRevision, commit_base_event_seq: commitBaseEventSeq });
          return { success: true };
        }

        if (normalized.includes("INSERT INTO live_command_receipts")) {
          const [gameId, commandId, actor, fingerprint, outcome, reason, eventSeq, gameplayRevision, resultJson = null] = params;
          const key = JSON.stringify([gameId, commandId]);
          if (receipts.has(key)) throw new Error("UNIQUE constraint failed: live_command_receipts");
          if (!["accepted", "rejected"].includes(outcome)) throw new Error("CHECK constraint failed: outcome");
          receipts.set(key, { game_id: gameId, client_command_id: commandId, actor_identity_id: actor, fingerprint, outcome, reason, event_seq: eventSeq, gameplay_revision: gameplayRevision, result_json: resultJson });
          return { success: true };
        }
        if (normalized.includes("INSERT INTO live_legacy_command_tombstones")) {
          const [gameId, commandId, evidenceJson] = params;
          const key = JSON.stringify([gameId, commandId]);
          if (tombstones.has(key)) throw new Error("UNIQUE constraint failed: live_legacy_command_tombstones");
          tombstones.set(key, { game_id: gameId, client_command_id: commandId, evidence_json: evidenceJson });
          return { success: true };
        }

        if (normalized.includes("INSERT INTO live_invites")) {
          const [token, gameId, sharedByRole] = params;
          shellInvites.set(token, {
            token,
            game_id: gameId,
            shared_by_role: sharedByRole,
          });
          return { success: true };
        }

        if (normalized.includes("INSERT INTO live_events")) {
          const [gameId, eventSeq, payloadJson] = params;
          const current = shellEvents.get(gameId) ?? [];
          if (current.some((row) => row.event_seq === eventSeq)) throw new Error("UNIQUE constraint failed: live_events");
          current.push({
            game_id: gameId,
            event_seq: eventSeq,
            payload_json: payloadJson,
          });
          current.sort((left, right) => left.event_seq - right.event_seq);
          shellEvents.set(gameId, current);
          return { success: true };
        }

        if (normalized.startsWith("UPDATE game_payloads SET format_version=2")) { const payload=payloads.get(params[0]);if(payload)payload.format_version=2;return {success:true};}
        if (normalized.startsWith("INSERT INTO game_payloads")) {payloads.set(params[0],{format_version:1,state_blob:structuredClone(params[1]),state_sha256:params[2]});return {success:true};}
        if (normalized.startsWith("DELETE FROM game_payloads")) {payloads.delete(params[0]);return {success:true};}
        if (normalized.startsWith("UPDATE live_games SET commit_base_event_seq=NULL,retention_activity_at=")) {const row=shellGames.get(params[0]);if(row)Object.assign(row,{retention_activity_at:params[1]?params[2]:row.retention_activity_at??row.created_at,outcome_status:params[3],next_actor_identity_id:params[4],move_count:params[5],commit_base_event_seq:null});return {success:true};}
        throw new Error(`Unsupported run query: ${normalized}`);
      },
      async run() { return statement.executeRun(); },
      executeFirst() {
        if (normalized.startsWith("SELECT activated_at,maintenance,canary_account_id")) return {
          activated_at:null,
          maintenance:0,
          canary_account_id:null,
          policy_version:3,
          phase:'guest_only',
          guest_play_enabled:1,
          account_play_enabled:0,
          account_services_available:0,
          account_launched_at:null,
          guest_disabled_at:null,
        };
        reads.push({ query: normalized, params: [...params] });
        if (normalized.includes("json_extract(payload_json, '$.targetDecisionId')")) return structuredClone([...archive.values()].filter(row => row.game_id === params[0] && JSON.parse(row.payload_json).kind === 'finalization' && JSON.parse(row.payload_json).targetDecisionId === params[1]).sort((a,b) => b.event_seq - a.event_seq || b.event_ordinal - a.event_ordinal)[0] ?? null);
        if (normalized.includes('FROM live_decision_archive')) return structuredClone(archive.get(JSON.stringify(params.slice(0,2))) ?? null);
        if (normalized.includes('FROM live_decision_attempts')) { const row = attempts.get(JSON.stringify(params.slice(0,3))); return structuredClone(row?.kind === params[3] ? row : null); }
        if (normalized.includes("FROM game_archives")) return null;
        if (normalized.includes("FROM game_payloads")) return structuredClone(payloads.get(params[0]) ?? null);
        if (normalized.includes("FROM live_command_receipts")) return structuredClone(receipts.get(JSON.stringify(params.slice(0, 2))) ?? null);
        if (normalized.includes("FROM live_legacy_command_tombstones")) return structuredClone(tombstones.get(JSON.stringify(params.slice(0, 2))) ?? null);

        if (
          normalized.includes("SELECT game_id, created_at, updated_at, state_json, event_seq FROM live_games WHERE game_id = ?1") ||
          normalized.includes("SELECT game_id, created_at, updated_at, state_json, event_seq, gameplay_revision FROM live_games WHERE game_id = ?1") ||
          normalized.includes("SELECT game_id, created_at, updated_at, state_json, event_seq, gameplay_revision, ownership_mode FROM live_games WHERE game_id = ?1") ||
          normalized.includes("SELECT state_json, event_seq FROM live_games WHERE game_id = ?1") ||
          normalized.includes("AS state_json, event_seq, gameplay_revision, ownership_mode, move_count FROM live_games WHERE game_id = ?1")
        ) {
          selectGameByIdCount += 1;
          const gameId = params[0];
          const override = nextGameReadOverrideById.get(gameId);
          if (override) {
            nextGameReadOverrideById.delete(gameId);
            const row = shellGames.get(gameId);
            return row
              ? {
                  game_id: row.game_id,
                  created_at: row.created_at,
                  updated_at: row.updated_at,
                  state_json: JSON.stringify(override),
                  event_seq: row.event_seq ?? 0,
                  gameplay_revision: row.gameplay_revision ?? 0,
                }
              : null;
          }
          const row = shellGames.get(gameId);
          return row
            ? {
                game_id: row.game_id,
                created_at: row.created_at,
                updated_at: row.updated_at,
                state_json: normalized.includes("json_remove(value") ? JSON.stringify({ ...JSON.parse(row.state_json), moves: (JSON.parse(row.state_json).moves ?? []).map(({snapshot, selectionSnapshot, ...summary}) => summary) }) : row.state_json,
                move_count: row.move_count,
                ownership_mode: row.ownership_mode,
                event_seq: row.event_seq ?? 0,
                gameplay_revision: row.gameplay_revision ?? 0,
              }
            : null;
        }

        if (normalized.includes("SELECT game_id, shared_by_role FROM live_invites WHERE token = ?1")) {
          const row = shellInvites.get(params[0]);
          return row ? { game_id: row.game_id, shared_by_role: row.shared_by_role } : null;
        }

        if (normalized.includes("SELECT COUNT(*) AS total_games FROM live_games")) {
          return { total_games: filterRowsForHomeQuery(normalized, params).length };
        }

        throw new Error(`Unsupported first query: ${normalized}`);
      },
      async first() { return statement.executeFirst(); },
      async all() {
        if (normalized.includes('FROM live_decision_attempts')) return { results: structuredClone([...attempts.values()].filter(row => row.game_id === params[0] && row.account_id === params[1] && row.kind === params[2] && row.sequence > params[3]).sort((a,b) => a.sequence - b.sequence).slice(0,params[4])) };

        if (normalized.includes('FROM live_decision_archive')) {
          const [gameId, after, ordinal, limit] = params;
          return { results: structuredClone([...archive.values()].filter(row => row.game_id === gameId && (row.event_seq > after || (row.event_seq === after && row.event_ordinal > ordinal))).sort((a,b) => a.event_seq - b.event_seq || a.event_ordinal - b.event_ordinal).slice(0,limit).map(row => ({ ...row, finalized_payload_json: [...archive.values()].filter(amendment => amendment.game_id === gameId && JSON.parse(amendment.payload_json).kind === 'finalization' && JSON.parse(amendment.payload_json).targetDecisionId === row.decision_id).sort((a,b) => b.event_seq - a.event_seq || b.event_ordinal - a.event_ordinal)[0]?.payload_json ?? null }))) };
        }
        if (normalized.includes('FROM live_decision_notes')) return { results: structuredClone([...notes.values()].filter(row => row.game_id === params[0] && row.account_id === params[1])) };
        reads.push({ query: normalized, params: [...params] });

        if (normalized.includes("SELECT game_id, created_at, updated_at, state_json, event_seq FROM live_games") || normalized.includes("SELECT game_id, created_at, updated_at, state_json, event_seq, gameplay_revision FROM live_games")) {
          const rows = sortRows(filterRowsForHomeQuery(normalized, params));
          const limitIndex = normalized.includes("LIMIT ?") ? params.length - 2 : null;
          const offsetIndex = normalized.includes("OFFSET ?") ? params.length - 1 : null;
          const limit = limitIndex === null ? rows.length : Number(params[limitIndex]);
          const offset = offsetIndex === null ? 0 : Number(params[offsetIndex]);
          const results = rows
            .slice(offset, offset + limit)
            .map((row) => ({
              game_id: row.game_id,
              created_at: row.created_at,
              updated_at: row.updated_at,
              state_json: row.state_json,
              event_seq: row.event_seq ?? 0,
              gameplay_revision: row.gameplay_revision ?? 0,
              ...(normalized.includes(", ownership_mode") ? { ownership_mode: row.ownership_mode } : {}),
            }));
          return { results };
        }

        if (normalized.includes("SELECT payload_json FROM live_events")) {
          const [gameId, lastEventSeq] = params;
          const results = (shellEvents.get(gameId) ?? [])
            .filter((row) => row.event_seq > lastEventSeq)
            .sort((left, right) => left.event_seq - right.event_seq)
            .map((row) => ({ payload_json: row.payload_json }));
          return { results };
        }

        throw new Error(`Unsupported all query: ${normalized}`);
      },
    };

    executors.set(statement, { read: normalized.startsWith("SELECT "), execute: () => normalized.startsWith("SELECT ") ? { success: true, results: [statement.executeFirst()].filter(row => row !== null) } : statement.executeRun() });
    return statement;
  };

  return {
    prepare,
    async batch(statements) {
      lastBatchSize = statements.length;
      // Execute synchronously so reads cannot observe intermediate statements.
      const tables = [shellGames, shellInvites, shellEvents, receipts, tombstones, archive, checkpoints, notes, attempts, payloads];
      const snapshots = tables.map((table) => structuredClone(table));
      const writes = statements.some(statement => !executors.get(statement)?.read);
      const failAt = writes ? batchFailureIndex : null;
      if (writes) batchFailureIndex = null;
      let results;
      try {
        results = statements.map((statement, index) => {
          if (index === failAt) throw new Error(`Injected batch failure at statement ${index}`);
          const execute = executors.get(statement);
          if (!execute) throw new Error("Statement belongs to another database");
          return execute.execute();
        });
      } catch (error) {
        tables.forEach((table, index) => { table.clear(); for (const [key, value] of snapshots[index]) table.set(key, value); });
        throw error;
      }
      if (writes && loseBatchResponse) { loseBatchResponse = false; throw new Error("Lost batch response after commit"); }
      return results;
    },
    getLastBatchSize() { return lastBatchSize; },
    failNextBatchAt(index) { batchFailureIndex = index; },
    loseNextBatchResponse() { loseBatchResponse = true; },
    getReceipt(gameId, commandId) { return structuredClone(receipts.get(JSON.stringify([gameId, commandId])) ?? null); },
    getTombstone(gameId, commandId) { return structuredClone(tombstones.get(JSON.stringify([gameId, commandId])) ?? null); },
    getInvite(token) { return structuredClone(shellInvites.get(token) ?? null); },
    reset() {
      shellGames.clear();
      shellInvites.clear();
      shellEvents.clear();
      receipts.clear();
      archive.clear(); checkpoints.clear(); notes.clear(); attempts.clear();
      payloads.clear();
      tombstones.clear();
      batchFailureIndex = null;
      loseBatchResponse = false;
      nextGameReadOverrideById.clear();
      selectGameByIdCount = 0;
      writes.length = 0;
      reads.length = 0;
    },
    overwriteGameState(gameId, update) {
      const row = shellGames.get(gameId);
      if (!row || typeof row.state_json !== "string") {
        return false;
      }
      const parsed = JSON.parse(row.state_json);
      const next = update(parsed);
      row.state_json = JSON.stringify(next);
      row.updated_at = next.updatedAt || row.updated_at;
      row.latest_activity_at = next.lastMoveAt || next.updatedAt || next.createdAt || row.latest_activity_at;
      row.player1_identity_id = next.player1?.identityId ?? null;
      row.player2_identity_id = next.player2?.identityId ?? null;
      row.has_smoke_identity = hasSmokeIdentity(next) ? 1 : 0;
      row.event_seq = next.eventSeq || row.event_seq || 0;
      shellGames.set(gameId, row);
      return true;
    },
    setNextGameReadOverride(gameId, state) {
      nextGameReadOverrideById.set(gameId, structuredClone(state));
    },
    getGameRow(gameId) { return structuredClone(shellGames.get(gameId) ?? null); },
    getGameState(gameId) {
      const row = shellGames.get(gameId);
      if (!row || typeof row.state_json !== "string") {
        return null;
      }
      return JSON.parse(row.state_json);
    },
    getEvents(gameId) {
      return structuredClone(shellEvents.get(gameId) ?? []);
    },
    getWrites() {
      return structuredClone(writes);
    },
    getReads() {
      return structuredClone(reads);
    },
    getStats() {
      return {
        selectGameByIdCount,
      };
    },
  };
};
