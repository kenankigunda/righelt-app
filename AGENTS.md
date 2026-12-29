# AGENTS.md

This file defines repo-specific operating rules for AI coding agents working in `/Users/kenankigunda/Documents/righelt/righelt-app`.

If the parent workspace `/Users/kenankigunda/Documents/righelt` is what is currently opened in Codex or Claude, treat `righelt-app` as the default git-aware execution root unless the task explicitly targets the sibling backlog repo.

The tracked sources of truth for the parent workspace bootstrap files live in `docs/ai/WORKSPACE_ROOT_AGENTS.template.md` and `docs/ai/WORKSPACE_ROOT_CLAUDE.template.md`; refresh the actual parent files with `pnpm setup:workspace`.
Whenever you change parent-workspace guidance or discoverability, update the relevant tracked template(s) in the repo and regenerate the parent `/Users/kenankigunda/Documents/righelt/AGENTS.md` and `/Users/kenankigunda/Documents/righelt/CLAUDE.md` in the same change so the live workspace files stay aligned with the tracked templates.
The parent workspace files must make it obvious that `/Users/kenankigunda/Documents/righelt/righelt-app/AGENTS.md` contains the full repo operating manual, including team shorthands, testing policy, branch/worktree rules, and backlog workflow instructions.

## 1) Core Principles

- Optimize for safe, incremental delivery over heroic one-shot changes.
- Keep changes scoped to the user request and current feature plan.
- Prefer explicit acceptance criteria, deterministic commands, and auditable logs.
- Do not silently change conventions; propose first when in doubt.
- For long ordered programs, use `skills/righelt-continuous-delivery/SKILL.md` and follow [the continuous delivery standard](docs/ai/CONTINUOUS_DELIVERY_DOS_AND_DONTS.md).

## Product decisions and documentation

Before changing a player workflow, read [UX principles](docs/UX_PRINCIPLES.md), the affected [web app contract](docs/RIGHELT_WEB_APP_SPEC.md), and its linked domain contract. [The feedback decision index](docs/UX_FEEDBACK_AUDIT.md#october-29-to-november-1-decision-index) records final approvals and superseded choices. Approved requirements describe intended behavior, not deployment status. Verify the current implementation and exact release evidence separately.

Before planning or changing material, depth, colors, forms, flyouts or mobile switcher presentation, read [the selected marble and glass contract](docs/ai/MATERIAL_UX_CONTRACT.md). It records approved intended design, not deployed behavior. Preserve current and incoming approved workflow decisions. The refresh requires independent UX-validator and product-tester review loops at planning and implementation, with repaired findings rechecked.

Generalize new feedback in the existing canonical contract. Record its final approval and supersession in the decision index. Do not turn an early proposal, selected preview control or implementation recommendation into a requirement. Keep process details out of product UI and coordinate edits to shared contracts with their active owners.

## 2) Skills Contract

For UI controls, follow `docs/ai/UI_CONTROL_CONTRACT.md`. All icon-only close/dismiss controls must use the shared `renderDismissButton` helper and its accessibility contract.

- Skills are turn-scoped. Re-mention required skills in each turn where they should apply.
- Non-default workflows belong in dedicated docs under `docs/ai/`.
- If a referenced skill is missing or unreadable:
  - state the issue briefly
  - continue with best-effort fallback using these AGENTS rules
  - avoid blocking unless the missing skill is strictly required

## 3) Worktree and Branch Conventions

- Branch convention: `codex/<short-topic-slug>`
- Reuse existing matching worktrees/branches when possible.
- Never delete worktrees or branches unless the user explicitly asks.
- Use one canonical branch and PR per feature, normally its parent ticket. Keep coherent commits and ongoing fixes in that PR; open it as a draft after the first reviewable push.
- Squash is the default merge method; rebase is available when explicitly chosen, and GitHub merge-commit merging is disabled. Follow `docs/ai/PR_WORKFLOW.md` for parallel work, shared prerequisites and consolidation. Existing merge authorization requirements still apply.

## 4) Testing Policy

The suite catalog, evidence profiles, focused-selection shadow and rollout rules are documented in `docs/ai/TESTING_STRATEGY.md`. `PR validation` over the exact `pr-gate` profile is the only blocking CI aggregate. `Full validation` is retired and must not be awaited. Broad `nightly-full` results are advisory: failed, pending or missing nightly evidence does not independently block review, merge or deployment. Keep explicit feature acceptance, independent review, authorization, retained-state proof and deployed-identity verification separate. Investigate confirmed product defects without restoring a blanket full-suite gate.

- Testing layers are standardized repo-wide:
  - `unit test` = one module/component in isolation
  - `integration test` = multiple components/subsystems or contract boundaries together
  - `E2E test` = the full browser workflow against the real local web + API stack
- Run only tests relevant to touched packages for the current change.
- Run required acceptance checks before final integration.
- Use the catalog-defined `pr-gate` checks for CI readiness. `pnpm test` and the complete nightly catalog are explicit diagnostics, not implicit merge prerequisites. Run additional tests only for mapped feature acceptance and affected contracts.
- If tests cannot run, state why and what remains unverified.
- Prefer deterministic, non-watch test commands in agent execution.
- Add and/or extend a comprehensive test set for the changed behavior, with explicit regression-focused assertions.
- Choose coverage at the lowest layer that proves the changed contract; do not duplicate assertions merely to satisfy multiple test labels. Keep browser semantics in browser integration and real authority, persistence and workflow proof in E2E.
- Every touched workflow must explicitly consider whether its `E2E` coverage should be added or expanded.
- Keep workflow success proof in `E2E` and keep variant/permutation depth in `integration` tests to avoid redundant browser matrices.
- Treat regression hardening as a default requirement for every change: validate changed behavior and affected adjacent contracts, reuse compatible evidence, and add regression tests for concrete risks at the lowest useful layer.
- Test plans should map expected behavior to source references such as spec sections, test matrix rows, and identified gaps requiring new tests.
- Validated correctness is a hard gate: do not advance a change to the next development step until required tests for the current step pass.



### Durable behavioral tests

Write new tests against executed production behavior, not product source text. Extract small helpers used by the app when needed, retain focused real-app wiring proof, and use native browser proof for native browser contracts. No source slicing/evaluation or implementation-spelling assertions. Only specific artifact contracts may receive new source-inspection exceptions. Migrate affected legacy assertions when changing their behavior, and show targeted negative proof for migrated regressions. Run `pnpm check:test-durability`. Follow [the durable testing standard](docs/ai/TESTING_STRATEGY.md#durable-tests-execute-behavior).

## 4.1) Task Resource Management

- Follow `docs/ai/RESOURCE_MANAGEMENT.md` for temporary servers, watchers, builds, browser tests and task-created preview tabs.
- Use supervised repo entrypoints or `pnpm resources:run --kind heavy|preview|idle -- COMMAND ARGS`. Track exact run/tab/session ownership. Never stop another task's resources.
- Inspect owned resources before heavy phases and at handoff. Clean temporary runs on completion, failure or cancellation. Close owned disposable previews through supported tools, reporting any tool limitation.
- Defer heavy launches under critical memory pressure; warning pressure is advisory. Exit code 75 is interrupted, retryable validation, never a pass. Preserve evidence and explicitly retry after recovery.
- Keep Codex open. Do not archive chats, kill processes by name, or delete worktrees to reduce memory use.

## 5) Git Safety and Change Hygiene

- Never use destructive git/file operations unless explicitly requested.
- Do not revert unrelated user changes in a dirty tree.
- Prefer non-interactive git commands.
- Prefer direct command invocation with stable argv shapes over shell-wrapper commands such as `/bin/zsh -lc ...` whenever possible.
- Use repo wrappers such as `./scripts/git-app.sh`, `./scripts/backlog-sync.sh`, `./scripts/backlog-git.sh`, `./scripts/backlog.sh`, and `./scripts/backlog-doc.sh` to keep repeated workflows stable across sessions and worktrees.
- Treat shell wrappers as a last resort for commands that genuinely require shell features or login-shell environment setup.
- Keep commits/changes scoped to the active task and acceptance criteria.

### Pre-approved command prefixes

The parent workspace permissions allow these command prefixes without interactive approval. Structure commands to start with one of these prefixes so workflows run uninterrupted:

| Prefix | Covers |
|---|---|
| `git ...` | All git operations when cwd is already the target repo |
| `./scripts/git-app.sh ...` | Git operations targeting the app repo from any cwd — use this instead of `cd <app-repo> && git ...` |
| `./scripts/backlog-sync.sh ...` | Backlog pull/push/commit bookends — use instead of `./scripts/backlog-git.sh pull --rebase origin main` |
| `./scripts/backlog-git.sh ...` | Raw git against the backlog repo |
| `./scripts/backlog.sh ...` | Backlog CLI wrapper (task create/edit/view/archive) |
| `./scripts/backlog-doc.sh ...` | Ticket doc path resolution |
| `backlog ...` | Direct backlog CLI invocation |
| `pnpm ...` | All pnpm scripts (dev, test, build, deploy, db, setup) |
| `npx playwright ...` | Direct Playwright E2E runs |
| `npx tsc ...` | Direct TypeScript type-checking |
| `node scripts/ ...` | All project node scripts |
| `gh ...` | GitHub CLI (PR creation, issue management, checks) |

**Key patterns to avoid** (these will trigger approval prompts):
- `cd <path> && git ...` — use `./scripts/git-app.sh ...` or `./scripts/backlog-git.sh ...` instead
- `/bin/zsh -lc "..."` or `bash -c "..."` — invoke the underlying command directly
- `./scripts/backlog-git.sh pull --rebase origin main` — use `./scripts/backlog-sync.sh pull` for the common case
- `gh pr edit ... --body $'...'` — use `gh pr edit ... --body-file <file>` for multiline PR descriptions so `gh pr` stays the stable leading prefix
- Piped or chained commands starting with a non-approved prefix — restructure so the approved command leads

For Codex local approval persistence, prefer saving a stable wrapper prefix for app pushes such as `./scripts/git-app.sh push` or `./scripts/git-app.sh push origin`. Do not save branch-qualified variants such as `./scripts/git-app.sh push origin codex/<branch>` because they only auto-approve that one branch name.

## Prelaunch compatibility

For explicitly disposable local development fixtures, prefer a scoped reset over adding adapters for retired formats. Production games and training evidence are retained data, regardless of launch status. Read `docs/ai/PRELAUNCH_COMPATIBILITY.md` before removing compatibility code or planning a reset.

- Identify current consumers and retained data first. Remove obsolete interpretation paths only with regression proof or an explicit reset prerequisite.
- Preserve accounts, trained model assets, checkpoint identity, historical evidence and provenance unless the user explicitly authorizes their disposal.
- Keep active authorization, idempotency receipts/tombstones, uncertain-save recovery, archive integrity, ownership boundaries and resource safeguards. Their age or naming is not a reason to remove them.
- Preserve every production game, including synthetic smoke games, as training data together with its move history, receipts and model provenance. The current improvement program authorizes no production game deletion, retention cleanup or destructive migration.
- Never run a hosted reset by inference from implementation, merge or deployment authorization. Document its exact scope, fencing, rollback and verification first.
- Preserve retained replay interpreters and the deployed reader/journal rollback floor; a writer flag being disabled does not remove those obligations.

## 5.1) Shared Constants Policy

- Any constant that defines shared runtime behavior, protocol semantics, cache policy, validation rules, game invariants, or other cross-module behavior must have a single source of truth.
- Generated files may mirror shared constants for runtime packaging, but they are never authoritative; update the source module first, then regenerate outputs.
- Do not duplicate shared constants across app, API, scripts, and tests when consumers can import the authoritative source safely.
- Exception: tests may keep literal values when they are asserting an external/public contract and importing the implementation constant would make the test tautological.

## 5.2) Scenario Terminology

- In this repo, `scenario` means a scenario record from `apps/web/scenarios/catalog.json`.
- Do not use `scenario` to refer to engine golden fixtures, parity fixture sets, or other legacy fixture artifacts.
- If older code or docs mention golden fixtures, treat that as legacy terminology and translate it mentally to either:
  - catalog-backed scenarios, if the context is current runtime/debug UX
  - legacy test artifacts, if the context is historical cleanup work
- When adding new code, docs, tests, or backlog tasks, use `catalog scenario` or just `scenario` for `catalog.json` entries and use `legacy fixture artifact` if you must mention the old data at all.

## 5.3) Player Naming in User-Facing Copy

- Apply this standing rule automatically to all future Righelt user-facing copy, not only T-145 result narration.
- Use this hierarchy: **You > PlayerName > Guest (one guest) > Guest 1 / Guest 2 (multiple guests)**.
- Refer to the viewer as "You" (or "you" within a sentence). Otherwise use the player's displayed name, including named guests and computer players. Use the Guest fallback only when no player name is available.
- In self-play, keep viewer-relative naming and identify the side with "as Red" or "as Blue" where needed. Example: "You won as Red in 12 moves after you retreated as Blue."
- Color every structured user-facing player identity to its known role. Preserve a non-color and screen-reader attribution. In History and replay self-play narration, show the actor visibly as "You" without a parenthetical color and retain "You, Red" or "You, Blue" in the accessible name. Never infer identity or role by matching display-name text.

## 5.4) Game Action Feedback

- For every new or changed CTA on the game route, explicitly classify whether its intended visible effect is immediate, delayed, and capable of changing the currently displayed board. Follow the standing contract in `docs/UX_PRINCIPLES.md`.
- An immediate or optimistic effect that is visible by the next paint does not show loading feedback. A delayed effect pulses only its triggering CTA; if it can change the current board, it also activates the board-border loading treatment.
- Stop initial loading feedback at the first intended visible effect, not at durable confirmation. For a locally initiated board change that remains unconfirmed, stay quiet for five seconds, then show board loading; after fifteen seconds retain board loading and add one deduplicated status message.
- Preserve `aria-busy`, focus, route/account ownership, reduced-motion static equivalents, and tokenized cleanup so an older operation cannot clear a newer one.

## 6) Communication Expectations

- State assumptions explicitly when inputs are incomplete.
- Before substantial edits, summarize intended action briefly.
- Report blockers early with concrete next options.
- Keep status updates concise and operational.

## 6.1) Team Shorthand

Shorthands are case-insensitive (for example: `cp = CP = Cp`).

- `Cp` = commit + push + wait before continuing
- `Cpn` = commit + push + take the next action
- `Opr` = open a PR and give me the link
  - Follow the PR writing guidance in §6.2 for titles and descriptions.
- `Dd` = do a deep investigation to understand holistically, give your diagnosis, and propose a change; wait before implementing
- `Dfix` = diagnose and fix
- `Ddfix` = do a deep investigation to diagnose and fix holistically
- `Rgr` = regression hardening pass: run the full relevant test pass, add or extend regression tests for the changed behavior and adjacent workflows, cover important edge cases, and report any remaining coverage gaps
- `Fhr` = fragility hardening review: use the workflow in `docs/ai/FRAGILITY_HARDENING_WORKFLOW.md` to think like a tester, identify creative failure modes and fragile adjacent behavior, verify them with targeted tests, fix issues found, and report any remaining risks
- `Tt` = use the tester skill to validate your work and make the corresponding fixes
- `Sb` = switch branch; expects either an explicit branch name or a description that can be used to infer the intended branch
- `Snb` = switch to a new `codex/` branch whose name is auto-derived from the most recent non-`main` changes in flight; reuse the active feature/topic slug when clear, otherwise derive a short descriptive slug from the latest branch/commit context and append a disambiguating suffix if needed
- `Snbom` = `Snb` off of `origin/main`
- `Sbtb` = switch back to this branch
- `Audit branches` = run the detailed branch audit workflow in `docs/BRANCH_AUDIT_WORKFLOW.md` and update `docs/BRANCH_AUDIT.md`
- `Aubr` = `Audit branches`
- `Cleanup branches` = use the latest on-disk contents of `docs/BRANCH_AUDIT.md` as the pre-cleanup baseline, rerun `Audit branches`, including updating `docs/BRANCH_AUDIT.md` when the audit changes, and stop if the refreshed audit differs from that baseline file state, reporting the difference; do not compare against only the last committed version; never modify `main`; before any local-only branch deletions, update `docs/REMOTE_ONLY_BRANCH_SUMMARIES.md` as needed for branches that will remain remote-only; then delete `(a)` branches from local and remote, delete `(d)` branches from local only, delete `(e)` branches from remote only, and remove summary entries from `docs/REMOTE_ONLY_BRANCH_SUMMARIES.md` after confirming the corresponding remote branches were deleted
- `Clbr` = `Cleanup branches`
- `Rbom` = rebase on latest origin main
- `Fp` = force push (`--force-with-lease`)
- `Mmp` = merge to main and push
- Ticket kick-off (`Tk` = **T**icket **K**ick-off) — uses the workflow in `docs/ai/TICKET_WORKFLOW.md`:
  - `Tk [t-###]` = kick off ticket: assign Lead, route by label (feature → PM + UXD + Architect; bug → PM + UXD + Architect; improvement → Architect only), run through Eng and final Tester validation
  - `Tkpm [t-###]` = run only the PM step for a ticket (spec must not yet exist)
  - `Tkuxd [t-###]` = run only the UXD step for a ticket (spec must already exist and still need visual-design refinement)
  - `Tka [t-###]` = run only the Architect step (spec must already include UX refinement, or ticket is an improvement)
  - `Tke [t-###]` = fan out Eng subtasks from an existing eng plan
  - `Tkv [t-###]` = run the Lead's final end-to-end Tester validation pass
  - Codex implementations should use the shared canon in `docs/ai/ticket-workflow/`, the `skills/ticket-*/SKILL.md` adapters, and the backlog wrapper scripts rather than MCP-only assumptions
- Sprint flows — uses the workflow in `docs/ai/TICKET_WORKFLOW.md`:
  - `Ps` = **P**lanning **S**print: drive all eligible tickets that are not yet `Ready for execution` through spec + visual design + eng planning to `Ready for execution`
  - `Ps [type]` = planning sprint filtered to a ticket type such as `feature`, `bug`, or `improvement`
  - `Ps [milestone]` = planning sprint filtered to a backlog milestone such as `Friend play alpha`
  - `Ps [type] in [milestone]` = planning sprint filtered to both ticket type and backlog milestone, such as `Ps features in friend play alpha`
  - `Es` = **E**xecution **S**print: drive all `Ready for execution` tickets through implementation + review to `Ready for acceptance`
  - `Es [type]` = execution sprint filtered to a ticket type such as `feature`, `bug`, or `improvement`
  - `Es [milestone]` = execution sprint filtered to a backlog milestone such as `Friend play alpha`
  - `Es [type] in [milestone]` = execution sprint filtered to both ticket type and backlog milestone

## 6.2) PR Writing

These rules apply whenever a PR is created or substantively updated, including outside `Opr`. Use `.github/pull_request_template.md` as the starting structure.

**Title:** Write a short, imperative description followed by applicable uppercase ticket IDs: `Improve reconnect recovery (T-114)` or `Improve account and invite recovery (T-108, T-114)`. Verify ticket mappings; omit the suffix for unticketed work. Do not use prefixes such as `[codex]` or `T-114:`.

**Description:** Use exactly these four second-level headings, in this order. Use prose or sentence-case bullets, whichever reads best. Scale detail to the change and write for a reviewer unfamiliar with the codebase.

- **Why:** Explain the underlying problem and product context, alternatives actually considered, and why the chosen approach fits. Draw from the ticket, spec, engineering plan, and recorded decisions; for unticketed work, use the request and documented investigation. Distinguish missing rationale from a documented choice not to evaluate alternatives. Never invent decision history.
- **What changed:** Explain the relevant code changes, their context, and their effect in plain language. Include descriptive, clickable links to the most useful changed lines in the GitHub PR diff. Verify the file, side, and line against the current diff; refresh links after substantive updates. When creating a PR, add verified links as soon as its number is available. Preserve dependencies, scope limits, and rollout constraints where relevant.
- **What was validated:** Describe behaviors checked, how they were checked, results, and meaningful gaps. Commands and counts are optional when useful. Distinguish local results, CI results, and evidence from older revisions; do not imply that earlier results validate the current head.
- **Additional evidence:** Include clearly labeled immutable evidence and stable review links from the validation flow when available. Identify the validated revision and label partial or stale evidence. If unavailable, state pending, blocked, or not applicable with a reason; never invent a URL.

Missing evidence alone does not prevent review. Existing testing, acceptance, and merge gates remain authoritative. Before handoff, check the title, all four headings, rationale sources, diff links, validation claims, and evidence status. Refresh the description as implementation decisions and validation results change.

## 7) Backlog

The backlog lives in a **separate sibling repo** (`../righelt-backlog` relative to this repo), always on `main`. It is the single source of truth for all task files, ticket docs (spec, eng-plan, test-plan, coordination-log), and authoring templates. It is not tracked by this repo's git history.

Full ticket workflow: `docs/ai/TICKET_WORKFLOW.md`.
Codex workflow setup check: `node scripts/check-ticket-workflow-setup.mjs`.

**Write path (preference order — same sync bookends for both):**

| Priority | Path | When to use |
|----------|------|-------------|
| 1 | `./scripts/backlog.sh` CLI wrapper | Always preferred |
| 2 | Direct file edit in backlog repo | Last resort only |

Before any backlog write, pull the latest from the shared repo. After any write, push so other worktrees see the change:
```
./scripts/backlog-sync.sh pull                        # before write
./scripts/backlog-sync.sh push                        # after write
```
For direct file edits (path 2), also commit manually before pushing:
```
./scripts/backlog-sync.sh commit -am "chore(backlog): update t-### <reason>"
```
`scripts/backlog.sh` wraps the `backlog` CLI and resolves the repo path dynamically (no hardcoded paths). `scripts/backlog-git.sh` runs git commands against the shared backlog repo from any worktree.
`scripts/backlog-sync.sh` provides the stable documented backlog `pull`, `push`, and `commit` bookends without requiring ad hoc shell strings.
`scripts/backlog-doc.sh` resolves canonical ticket doc paths in the backlog repo for `spec`, `eng-plan`, `test-plan`, and `coordination-log`.
`scripts/git-app.sh` runs git commands against the current app checkout or worktree.

**Reference artifacts:** when a backlog task or ticket doc mentions a screenshot, mock, or other reference artifact, copy that file into the backlog repo (typically `backlog/assets/`) before or alongside the task/doc write, reference the repo-backed path from the markdown/task metadata, and include the artifact in the same push. Do not leave task descriptions pointing only at ad hoc local paths or unattached filenames.

**Conflict policy:** task files are one file per ID — concurrent writes to different tickets never conflict. If two agents write the same task concurrently, the second push fails; that agent should `pull --rebase` and re-attempt.

**Branch and worktree tracking:** when a ticket moves to In Progress, the Lead sets these optional frontmatter fields on the parent task:
```yaml
branch: "claude/funny-mayer"
worktree: "funny-mayer"
```
Clear (or leave as audit trail) when the ticket moves to Ready for acceptance.

**Ticket documents** (spec, eng-plan, test-plan, coordination-log) are stored in the backlog repo under `backlog/docs/tickets/t-###/`. Authoring templates are at `backlog/docs/SPEC_TEMPLATE.md` and `backlog/docs/ENG_PLAN_TEMPLATE.md` in the backlog repo. When agents write these files, they write to the backlog repo path, not to the main repo.

- Use `./scripts/backlog.sh task create`, `task edit`, `task archive`, and `task view` for all task operations so filenames and metadata stay consistent.
- Edit task files directly only when the `backlog` CLI is unavailable or cannot perform the required operation.
- Canonical active task filenames follow `backlog/tasks/t-### - <CLI slug>.md`. Subtasks follow `t-###.NN - <CLI slug>.md`.
- **Completed/archived tasks** are moved to `backlog/completed/` by `task archive`. If a ticket ID referenced in dependencies or other docs cannot be found in `backlog/tasks/`, check `backlog/completed/` before concluding it does not exist.
- The `<CLI slug>` is not the raw title. Match the CLI naming shape:
  - replace spaces with `-`
  - remove separator punctuation such as `/`, `:`, commas, apostrophes, brackets, and parentheses instead of preserving them as spaces
  - preserve meaningful token characters the CLI keeps, such as `.` inside names like `Backlog.md`
  - collapse repeated hyphens and trim leading/trailing hyphens
- Manual filename examples that match the CLI:
  - `History destruction record` → `t-001 - History-destruction-record.md`
  - `Use team agents + Backlog.md for more robust development` → `t-047 - Use-team-agents-Backlog.md-for-more-robust-development.md`
  - `Allow piece selection for non-active situations with limited info (historical move / viewer / non-active player)` → `t-014 - Allow-piece-selection-for-non-active-situations-with-limited-info-historical-move-viewer-non-active-player.md`


## 7) Scope of This File

- These rules are repo defaults.
- Direct user instructions take precedence.
- System/developer constraints still apply above this file.

## Validation evidence and PR shepherding

Use the released validation checkout named by the rendered parent workspace `AGENTS.md` for local validation or integrated PR shepherding. It is pinned to a merged release. Invoke its CLI with an explicit `--candidate /absolute/path`, and never substitute candidate-local tooling. When developing validation tooling itself, review and test the candidate changes in isolation, then release and install them separately.

Validate introduced behavior and affected contracts, reuse compatible exact-revision evidence, and finish with required combined proof. Curate screenshots while preserving raw artifacts. Independent review is bounded to the coherent diff and changed findings. Separate ready-for-review, merge-ready/authorized, and activation-ready/authorized states. Scheduling is opt-in; a paused automation stays paused. Parent workspace templates are applied only during the explicit released installation, not while this tooling branch is under review.

An independent review may be performed by a separate in-session subagent with a bounded review task. Prefer that path when it is available. Do not interpret “independent review” as requiring `codex review`, a third-party reviewer, or any other tool that transmits source outside the current agent environment. Use an external review service only after the user separately and explicitly approves that transmission. A missing external-review approval is not a blocker when an in-session subagent can perform the required review.

Validation publication is paused by default until explicitly resumed by the user. Deliver the generated local `evidence.md` and key inspected screenshot embeds directly in the Codex task. Preserve validation, independent review, merge and activation gates.

## Proportionate validation and evidence reuse

Follow `docs/ai/VALIDATION_EVIDENCE_POLICY.md` in the pinned released tools. Inspect `plan --candidate /absolute/path` before executing. New version 3 plans require a concrete acceptance or regression reason for every additional check and reuse compatible proof across runs. Keep the full stable current-head PR gate. Recheck only invalidated evidence after repairs, reuse unchanged review and images, and stop when acceptance questions are answered. Retained proof is required at affected state boundaries, not automatically for every feature. Within the authorized delivery order, implement, review, push and run CI for the next change while the preceding merge is in main CI or deployment verification. Only the next merge waits for required verification of the preceding deployment. Serialize local heavy jobs through the resource queue and preserve any explicit user wait command. Existing explicit acceptance, authorization, production-data protection and exact deployed identity remain required. CI narrowing is separate.
