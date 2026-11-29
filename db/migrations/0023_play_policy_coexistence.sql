-- Additive policy for guest/account coexistence. account_only remains blocked.
ALTER TABLE account_cutover ADD COLUMN policy_version INTEGER NOT NULL DEFAULT 3 CHECK(policy_version=3);
ALTER TABLE account_cutover ADD COLUMN phase TEXT NOT NULL DEFAULT 'guest_only' CHECK(phase IN ('guest_only','coexistence','account_only'));
ALTER TABLE account_cutover ADD COLUMN guest_play_enabled INTEGER NOT NULL DEFAULT 1 CHECK(guest_play_enabled IN (0,1));
ALTER TABLE account_cutover ADD COLUMN account_play_enabled INTEGER NOT NULL DEFAULT 0 CHECK(account_play_enabled IN (0,1));
ALTER TABLE account_cutover ADD COLUMN account_services_available INTEGER NOT NULL DEFAULT 0 CHECK(account_services_available IN (0,1));
ALTER TABLE account_cutover ADD COLUMN account_launched_at INTEGER CHECK(account_launched_at IS NULL OR (typeof(account_launched_at)='integer' AND account_launched_at>=0));
ALTER TABLE account_cutover ADD COLUMN guest_disabled_at INTEGER CHECK(guest_disabled_at IS NULL OR (typeof(guest_disabled_at)='integer' AND guest_disabled_at>=0));

CREATE TRIGGER account_play_policy_monotonic BEFORE UPDATE ON account_cutover
WHEN NEW.policy_version!=3
 OR NEW.phase='account_only'
 OR NEW.guest_disabled_at IS NOT NULL
 OR (OLD.phase='coexistence' AND NEW.phase!='coexistence')
 OR (OLD.account_launched_at IS NOT NULL AND NEW.account_launched_at IS NOT OLD.account_launched_at)
 OR (NEW.phase='coexistence' AND (NEW.account_launched_at IS NULL OR NEW.canary_account_id IS NULL))
BEGIN SELECT RAISE(ABORT,'account_only_not_authorized'); END;

-- Replace the old global-cutover guards with mode-aware guards. The view is
-- evaluated inside the same transaction as the short-lived account or storage
-- permit, so child rows cannot cross ownership modes.
DROP TRIGGER account_game_insert_cutover;
DROP TRIGGER account_game_update_cutover;
DROP TRIGGER account_game_delete_cutover;
DROP TRIGGER live_invites_insert_cutover;
DROP TRIGGER live_invites_update_cutover;
DROP TRIGGER live_invites_delete_cutover;
DROP TRIGGER live_events_insert_cutover;
DROP TRIGGER live_events_update_cutover;
DROP TRIGGER live_events_delete_cutover;
DROP TRIGGER live_command_receipts_insert_cutover;
DROP TRIGGER live_command_receipts_update_cutover;
DROP TRIGGER live_command_receipts_delete_cutover;
DROP TRIGGER live_legacy_command_tombstones_insert_cutover;
DROP TRIGGER live_legacy_command_tombstones_update_cutover;
DROP TRIGGER live_legacy_command_tombstones_delete_cutover;
DROP TRIGGER game_payloads_insert_cutover;
DROP TRIGGER game_payloads_update_cutover;
DROP TRIGGER game_payloads_delete_cutover;

CREATE VIEW play_policy_authorized_game_writes AS
SELECT g.game_id
FROM live_games g JOIN account_cutover c ON c.singleton=1
WHERE (
  g.ownership_mode='legacy_guest'
  AND c.phase IN ('guest_only','coexistence')
  AND c.guest_play_enabled=1
  AND c.maintenance=0
  AND NOT EXISTS(SELECT 1 FROM account_game_write_permits p WHERE p.game_id=g.game_id)
) OR (
  g.ownership_mode='account_v1'
  AND c.phase IN ('guest_only','coexistence')
  AND c.account_play_enabled=1
  AND c.account_services_available=1
  AND EXISTS(SELECT 1 FROM account_game_write_permits p WHERE p.game_id=g.game_id)
  AND ((c.phase='coexistence' AND c.maintenance=0) OR (c.maintenance=1 AND
    g.has_smoke_identity=1
    AND g.player1_identity_id=c.canary_account_id
    AND g.player2_identity_id=g.player1_identity_id
    AND EXISTS(SELECT 1 FROM account_game_write_permits p WHERE p.game_id=g.game_id AND p.actor_id=c.canary_account_id)
  ))
);

CREATE TRIGGER play_policy_game_insert BEFORE INSERT ON live_games
WHEN ((SELECT maintenance FROM account_cutover WHERE singleton=1)=1 AND NOT COALESCE((
  NEW.ownership_mode='account_v1' AND NEW.has_smoke_identity=1 AND NEW.player1_identity_id=(SELECT canary_account_id FROM account_cutover WHERE singleton=1)
  AND NEW.player2_identity_id=NEW.player1_identity_id AND EXISTS(SELECT 1 FROM account_game_write_permits WHERE game_id=NEW.game_id AND actor_id=NEW.player1_identity_id)),0))
 OR (NEW.ownership_mode='legacy_guest' AND NOT ((SELECT phase FROM account_cutover WHERE singleton=1) IN ('guest_only','coexistence') AND (SELECT guest_play_enabled FROM account_cutover WHERE singleton=1)=1 AND NOT EXISTS(SELECT 1 FROM account_game_write_permits WHERE game_id=NEW.game_id)))
 OR (NEW.ownership_mode='account_v1' AND NOT ((SELECT phase FROM account_cutover WHERE singleton=1) IN ('guest_only','coexistence') AND (SELECT account_play_enabled FROM account_cutover WHERE singleton=1)=1 AND (SELECT account_services_available FROM account_cutover WHERE singleton=1)=1 AND EXISTS(SELECT 1 FROM account_game_write_permits WHERE game_id=NEW.game_id) AND (((SELECT phase FROM account_cutover WHERE singleton=1)='coexistence' AND (SELECT maintenance FROM account_cutover WHERE singleton=1)=0) OR (SELECT maintenance FROM account_cutover WHERE singleton=1)=1)))
BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;

CREATE TRIGGER play_policy_game_update BEFORE UPDATE ON live_games
WHEN NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits p WHERE p.game_id=OLD.game_id AND p.event_seq=OLD.event_seq AND (((p.operation='restore' AND NEW.event_seq=OLD.event_seq) OR (p.operation='archive' AND NEW.event_seq=OLD.event_seq+1)) OR (p.operation='view' AND NEW.event_seq=OLD.event_seq+1 AND OLD.ownership_mode='account_v1')) AND NEW.game_id=OLD.game_id AND NEW.ownership_mode=OLD.ownership_mode AND NEW.gameplay_revision=OLD.gameplay_revision AND NEW.created_at=OLD.created_at AND NEW.updated_at=OLD.updated_at AND NEW.latest_activity_at=OLD.latest_activity_at AND NEW.player1_identity_id IS OLD.player1_identity_id AND NEW.player2_identity_id IS OLD.player2_identity_id AND NEW.has_smoke_identity=OLD.has_smoke_identity AND NEW.retention_activity_at IS OLD.retention_activity_at AND NEW.outcome_status=OLD.outcome_status AND NEW.next_actor_identity_id IS OLD.next_actor_identity_id AND NEW.move_count=OLD.move_count) AND (
 NEW.game_id!=OLD.game_id OR NEW.ownership_mode!=OLD.ownership_mode
 OR ((SELECT maintenance FROM account_cutover WHERE singleton=1)=1 AND NOT COALESCE((
  NEW.ownership_mode='account_v1' AND OLD.has_smoke_identity=1 AND NEW.has_smoke_identity=1 AND NEW.player1_identity_id=(SELECT canary_account_id FROM account_cutover WHERE singleton=1)
  AND NEW.player2_identity_id=NEW.player1_identity_id AND EXISTS(SELECT 1 FROM account_game_write_permits WHERE game_id=NEW.game_id AND actor_id=NEW.player1_identity_id)),0))
 OR (NEW.ownership_mode='legacy_guest' AND NOT ((SELECT phase FROM account_cutover WHERE singleton=1) IN ('guest_only','coexistence') AND (SELECT guest_play_enabled FROM account_cutover WHERE singleton=1)=1 AND NOT EXISTS(SELECT 1 FROM account_game_write_permits WHERE game_id=NEW.game_id)))
 OR (NEW.ownership_mode='account_v1' AND NOT ((SELECT phase FROM account_cutover WHERE singleton=1) IN ('guest_only','coexistence') AND (SELECT account_play_enabled FROM account_cutover WHERE singleton=1)=1 AND (SELECT account_services_available FROM account_cutover WHERE singleton=1)=1 AND EXISTS(SELECT 1 FROM account_game_write_permits WHERE game_id=NEW.game_id) AND (((SELECT phase FROM account_cutover WHERE singleton=1)='coexistence' AND (SELECT maintenance FROM account_cutover WHERE singleton=1)=0) OR (SELECT maintenance FROM account_cutover WHERE singleton=1)=1)))
)
BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;

-- Child rows follow the immutable ownership mode of their parent game. Storage
-- lifecycle permits remain a separate, non-gameplay authority.
CREATE TRIGGER play_policy_game_delete BEFORE DELETE ON live_games
WHEN NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=OLD.game_id)
BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;

CREATE TRIGGER play_policy_event_insert BEFORE INSERT ON live_events WHEN NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=NEW.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=NEW.game_id) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;
CREATE TRIGGER play_policy_event_update BEFORE UPDATE ON live_events WHEN NEW.game_id!=OLD.game_id OR (NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=NEW.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=NEW.game_id)) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;
CREATE TRIGGER play_policy_event_delete BEFORE DELETE ON live_events WHEN NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=OLD.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=OLD.game_id) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;

CREATE TRIGGER play_policy_receipt_insert BEFORE INSERT ON live_command_receipts WHEN NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=NEW.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=NEW.game_id) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;
CREATE TRIGGER play_policy_receipt_update BEFORE UPDATE ON live_command_receipts WHEN NEW.game_id!=OLD.game_id OR (NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=NEW.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=NEW.game_id)) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;
CREATE TRIGGER play_policy_receipt_delete BEFORE DELETE ON live_command_receipts WHEN NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=OLD.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=OLD.game_id) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;

CREATE TRIGGER play_policy_tombstone_insert BEFORE INSERT ON live_legacy_command_tombstones WHEN NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=NEW.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=NEW.game_id) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;
CREATE TRIGGER play_policy_tombstone_update BEFORE UPDATE ON live_legacy_command_tombstones WHEN NEW.game_id!=OLD.game_id OR (NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=NEW.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=NEW.game_id)) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;
CREATE TRIGGER play_policy_tombstone_delete BEFORE DELETE ON live_legacy_command_tombstones WHEN NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=OLD.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=OLD.game_id) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;

CREATE TRIGGER play_policy_invite_insert BEFORE INSERT ON live_invites WHEN NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=NEW.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=NEW.game_id) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;
CREATE TRIGGER play_policy_invite_update BEFORE UPDATE ON live_invites WHEN NEW.game_id!=OLD.game_id OR (NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=NEW.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=NEW.game_id)) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;
CREATE TRIGGER play_policy_invite_delete BEFORE DELETE ON live_invites WHEN NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=OLD.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=OLD.game_id) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;

CREATE TRIGGER play_policy_payload_insert BEFORE INSERT ON game_payloads WHEN NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=NEW.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=NEW.game_id) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;
CREATE TRIGGER play_policy_payload_update BEFORE UPDATE ON game_payloads WHEN NEW.game_id!=OLD.game_id OR (NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=NEW.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=NEW.game_id)) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;
CREATE TRIGGER play_policy_payload_delete BEFORE DELETE ON game_payloads WHEN NOT EXISTS(SELECT 1 FROM play_policy_authorized_game_writes WHERE game_id=OLD.game_id) AND NOT EXISTS(SELECT 1 FROM storage_lifecycle_permits WHERE game_id=OLD.game_id) BEGIN SELECT RAISE(ABORT,'play_policy_write_denied'); END;
