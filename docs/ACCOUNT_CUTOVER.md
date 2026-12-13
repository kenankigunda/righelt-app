# Account and guest coexistence rollout

T-123 owns the production launch contract. This runbook authorizes `guest_only` to `coexistence`; it does not authorize `account_only`, guest-write shutdown, guest-data deletion, mixed seats, seat claiming, or guest-to-account transfer.

## Policy boundary

Migration `0023_play_policy_coexistence.sql` adds policy version 3. Bootstrap reports `phase`, `guestPlayEnabled`, `accountPlayEnabled`, `accountServicesAvailable`, and `maintenance`. The client play/auth protocol is version 3, so older clients reload or fail closed.

| Phase | Signed out | Signed in | Guest games | Account games |
| --- | --- | --- | --- | --- |
| `guest_only` | Guest play | Account entry hidden | Read/write | Private maintenance canary only |
| `coexistence` | Guest play | Account play | Read/write | Read/write |
| `account_only` | Not available in this release | Not available in this release | Not available in this release | Not available in this release |

Games remain homogeneous: `legacy_guest` or `account_v1`. The server derives ownership for new games from the authenticated session. Guest writes require guest policy, no authenticated account authority, and the current browser guest identity. Account writes require account ownership, a valid session, available account services, and a short-lived database permit in the same transaction as the game mutation. Account failure never falls back to guest authority.

Global maintenance pauses both modes. The only write exception is the configured authenticated canary's server-marked self-play account game. Reads remain available. A credential outage pauses account entry and account-game writes; session inspection and explicit logout remain available so a user can return to independent guest play.

Signed-in Home lists account games only. Signed-out Home lists guest games only. A direct link opened in the opposite mode is view-only and prompts sign-in or logout.

## Prepare under `guest_only`

1. Confirm Phase 1 recovery is production-verified and record the exact deployed client and server identities.
2. Apply additive migrations through `0023`. Confirm `status` reports policy version 3, `guest_only`, guest play enabled, account play disabled, account services unavailable, and maintenance off.
3. Deploy the coexistence-aware release with account services disabled. Verify the exact deployed identities, signed-out guest creation/play, retained guest receipt recovery, and old-client fail-safe behavior.
4. Run `node scripts/account-cutover.mjs pause --remote`. Confirm maintenance is on before provisioning account services.
5. Deploy the private hash/admission services and API configuration with `AUTH_ENABLED=true`, then run `node scripts/account-cutover.mjs provision --remote`. Bootstrap must remain `guest_only`; public account entry and the Turnstile site key remain hidden while the credential API becomes available for private provisioning.
6. Provision the dedicated synthetic canary through the normal credential service and record its immutable account ID in `ACCOUNT_CANARY_ID`. Do not use a customer account or insert credential rows directly.
7. Run `node scripts/account-cutover.mjs prepare-canary --remote`. Confirm maintenance remains on, account services are available, and only the canary is eligible for account-game writes.

Keep `AUTH_HMAC_SECRET`, `TURNSTILE_SECRET`, the canary password, and provider credentials in the secret store. Do not record passwords, cookies, tokens, request bodies, or raw credential responses. The API and authentication Workers remain private service bindings; no public Worker route is introduced.

## Canary and launch

While policy is still `guest_only` and maintenance is on, use normal Pages requests and the canary session to prove registration/login, account self-play creation, join/play, cross-device continuity, lost-response recovery, password/session revocation, logout, and no stale command replay. Also prove that ordinary account writes and every guest write are paused.

After the immutable canary ID and protected smoke credentials are recorded in the `Dev` environment, dispatch `Production account canary` from `main` with the exact deployed commit SHA, the observed `X-Righelt-Server-Build` UUID, and the acknowledgement `RUN_PRIVATE_CANARY`. The workflow does not deploy or change policy. It verifies both public client and API Worker identities before and after the journey, requires the private `guest_only` maintenance state throughout, runs the authenticated journey with secrets confined to the environment, and emits only sanitized check names. Preserve the successful run URL as production acceptance evidence. The workflow deliberately does not create another unprivileged account: retain the separate pre-binding request evidence showing that an ordinary synthetic account write and a guest write both received the maintenance refusal.

When the complete canary journey and rollback rehearsal pass:

1. Run `node scripts/account-cutover.mjs launch --remote`. This records `account_launched_at`, changes phase to `coexistence`, and keeps maintenance on.
2. Verify bootstrap exposes public account entry only in `coexistence`, while both guest and account gameplay remain paused.
3. Run `node scripts/account-cutover.mjs reopen --remote` for a tightly observed acceptance window.
4. Immediately smoke both modes in the same deployed release: signed-out guest create/play/reload and signed-in account register/login/create/play/reload. Verify Home separation and opposite-mode direct links.
5. If either smoke fails, run `pause` immediately and follow the rollback section. Production acceptance is complete only after both smokes pass and deployed identities still match the reviewed release.

The operator tool uses Wrangler D1 access, not an application administration endpoint. `account_only` and guest deletion have no command in this release.

## Account-launch rollback

Never deploy a release that cannot understand policy version 3 or coexistence data.

1. Run `pause` and confirm maintenance is on.
2. Run `guest-rollback`. This disables account entry and account-game writes while retaining account data, sessions, the `coexistence` phase, and maintenance.
3. Verify bootstrap, guest ownership guards, retained guest history, and the exact deployed identities. Do not delete or rewrite account data.
4. Run `reopen-guest` only after the guest safety checks pass. Then perform a signed-out guest smoke. If it fails, run `pause` again and stop for direction.

Do not restore the retired global marker, revert to an account-unaware release, enable mixed seats, or reinterpret an account command as a guest command. The future `account_only` transition and guest-data deletion require their separate blocked ticket and new manual authorization.

## Local and CI evidence

Run `pnpm check:test-durability` before slower checks. The API tests exercise the real migration SQL across `guest_only`, private canary, `coexistence`, maintenance, and credential outage. The account browser stack provisions a synthetic canary through the real credential service, then applies the fixed `/prepare-canary`, `/launch-coexistence`, `/maintenance-on`, and `/maintenance-off` controls on a loopback-only fixture endpoint. Browser-origin control requests are rejected.

Run the full account journey in Chromium, Firefox, and WebKit, plus the independent guest smoke. Exact `PR validation` (`pr-gate`) is the blocking CI aggregate; advisory nightly evidence is not a release gate. Production activation additionally requires the authenticated canary, rollback readiness, and exact deployed client/server identity verification.
