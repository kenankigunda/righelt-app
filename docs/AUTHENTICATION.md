# Authentication implementation

T-108 established first-party username/password accounts. T-123 owns their public launch alongside existing guest play. See [the coexistence runbook](ACCOUNT_CUTOVER.md).

## Runtime configuration

| Binding or setting | Purpose |
| --- | --- |
| `DB` | D1 database with migrations through `0023_play_policy_coexistence.sql`. |
| `HASH_SERVICE` | Private binding to the password-admission Worker. |
| `AUTH_ENABLED` | Makes credential services technically available; policy still controls public entry and gameplay. |
| `AUTH_ALLOWED_ORIGINS` | Exact allowed HTTPS origins. No wildcard or trailing slash. |
| `AUTH_HMAC_SECRET` | 32 independently random bytes encoded as 64 lowercase hex characters. |
| `TURNSTILE_SECRET` | Server-side challenge secret. |

Keep secrets in the provider secret store. Never log credentials, recovery material, cookies, tokens, request bodies, or secret values. The admission and hash Workers have no public route and no weaker-hash fallback.

## Session and request contract

Account responses are non-cacheable. JSON mutations require an exact allowed `Origin`, `Content-Type: application/json`, `X-Righelt-Auth: 1`, auth protocol version 3, and the public session context returned by hydration. The opaque cookie is Secure, HttpOnly, SameSite=Lax, and host-only. Actor identity always comes from the server session; client identity fields must match and never grant authority.

Credential-service outage blocks registration, login, password/profile mutations, and account-game writes. Session inspection and explicit logout remain available. Logout retires local authority immediately and completes server revocation after active requests settle; a retained command journal preserves unresolved account commands for later recovery under the same authenticated context. No account failure downgrades to guest authority.

## Game authorization

Policy version 3 keeps `legacy_guest` and `account_v1` games homogeneous. A signed-out creation produces a guest game; a signed-in creation produces an account game. Guest writes require guest policy and browser guest identity with no authenticated account session. Account writes require account policy, a current session, account ownership, and account-service availability.

Game state, events, invitations, receipts, revision guards, policy permits, and session guards commit in one D1 transaction. Durable revocation notifications prompt socket rechecks; every personalized response independently rechecks authority. Direct links in the wrong mode are sanitized view-only projections.

## Validation

Run `pnpm check:test-durability`, `pnpm typecheck`, `pnpm test:api-handler`, and the affected web tests. The isolated HTTPS account stack uses real local admission/hash Workers and a fresh D1 database, provisions a synthetic canary through the credential API, and launches local coexistence through fixed loopback-only controls. It never changes production configuration.

Browser acceptance covers registration, login, account create/join/play, cross-device continuity, recovery, password/session revocation, logout, no stale replay, maintenance, credential outage, Home separation, and opposite-mode direct links. The independent guest smoke proves guest creation/play remains functional in the same release. Production acceptance additionally requires the reviewed canary and exact deployed identity verification.
