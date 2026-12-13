# Righelt UX Principles

Read the [selected marble and glass contract](ai/MATERIAL_UX_CONTRACT.md) before planning or changing material presentation. It owns the approved November 1 visual extension while preserving the latest approved product workflows. Selection does not imply implementation or deployment.

This document defines the shared UX canon for the Righelt web app shell. It covers information architecture, visual identity, motion, feedback, sound, accessibility, and the overall quality bar for a slick, modern, non-generic experience.

Righelt should feel clean and easy to play at a glance, but also distinct. The goal is not "generic modern app" polish. The goal is a recognizable shell with its own calm personality, built around the game's player colors, strong layout rhythm, stable feedback, and a clear sense of responsiveness.

External references that informed these principles include Apple Human Interface Guidelines, Material responsive-layout guidance, Atlassian message design guidance, Carbon notification accessibility guidance, and the general product qualities seen in clean online game surfaces such as NYT Games. These are inputs, not a brand template to copy.

## Core Experience Goals

- Make primary play and decision-making feel immediate, legible, and low-friction.
- Keep the shell visually calm, never crowded, jumpy, or overly ornamental.
- Use polish to increase confidence and delight, not to show off animation or effects.
- Preserve a distinctive Righelt personality so the product does not feel like default framework chrome.
- Maintain accessibility as a first-class requirement, not a cleanup pass.
- Favor clarity that feels confident and playful over enterprise-heavy density.
- Make repeated use feel pleasant: interactions should feel composed, readable, and quietly rewarding over many sessions.
- Build recognition through consistency so players can tell they are in Righelt from color, spacing, feedback, and shell tone alone.

## Core Information Architecture Principle

- Equivalent pieces of information should occupy equivalent vertical positions across sibling surfaces.
- When one card or row omits optional supporting content, preserve the baseline of the remaining shared content rather than letting the stack collapse.
- This keeps scan patterns stable and prevents role, status, or timestamp lines from visually "jumping" between adjacent cards.

## Game Card Rule

- In home page game cards, the primary role line must appear at the same height whether the player controls one seat or both seats.
- Removing optional supporting copy, such as local self-connection text, must not change the vertical placement of the role line relative to neighboring cards.
- When necessary, reserve the missing row with hidden placeholder space instead of introducing visible filler copy.

## Future UI Guidance

- Apply this rule anywhere we present repeated metadata stacks, including future game cards, summaries, flyouts, and side-by-side status surfaces.
- Treat stable row ordering and stable row height as part of the product's information architecture, not just a visual polish detail.
- If a design change removes one row from only some siblings, explicitly decide whether a placeholder or other layout reservation is needed to preserve alignment.

## Hierarchy and Playability Principle

- The most important action or piece of information on a screen should be immediately obvious without scanning the entire page.
- Favor one clear primary action or decision area per view state. Secondary actions should be visually subordinate.
- Game-state comprehension beats decorative density. Any added styling must preserve quick understanding of whose turn it is, what changed, and what the player can do next.
- Prefer concise, high-signal UI copy over verbose helper text. When extra explanation is needed, stage it behind the primary path instead of forcing it into the main flow.

## Approachable Copy Principle

- Write all user-facing text as if speaking to a first-time player who just wants to play. Technical accuracy is not an excuse for jargon.
- Prefer interaction design, position, icons and visual hierarchy to explain routine interface states. Remove neutral copy that merely repeats an evident state or a stronger message. Preserve meaningful status, action, authority, error, recovery and accessibility context. Color or animation alone cannot carry essential meaning.
- Friendly copy and brand atmosphere are useful product content. Keep all three Home lines: "Take your seat", "Start something new", and "A familiar rival, or a new challenge? You decide." Keep "Link copied! Ready to share." Brevity alone is not a reason to remove warmth.
- Judge copy in context. "Game finished" above the result heading is redundant. A finish notification during deliberate History review communicates a new event and must retain the approved result information. Keep useful screen-reader context without repeating the focused heading.
- Keep clear preparation and readiness feedback, including a friendly acknowledgement when a game becomes ready. Do not remove readiness feedback before an equally clear replacement is delivered.
- Suppress idle "Latest: Ready", not meaningful Latest events. Preserve approved causes, player identity, required instructions and useful empty states. For changed surfaces, review both removals and the approved copy that must remain.
- Use natural, first-person phrasing ("You are Player 1") over label-colon-value patterns ("Role: Player 1"). The player is a person in a game, not a row in a database.
- Hide empty optional lists. Explicit audience state is an exception: Viewers uses None when empty, as specified in the [Players contract](ai/PLAYERS_CARD_CONTRACT.md).
- Error and recovery messages should describe what is happening for the player, not what the system is doing internally. Avoid words like "sync," "optimistic," "authoritative," "server," "route," "snapshot," or "live state" in routine messages. Technical details belong in the optional, privacy-filtered [Details disclosure](ai/GAME_RECOVERY.md#presentation-and-diagnostics) and debug report, rather than the main message.
- Explainer text attached to actions should be short enough to read in one breath. If an explanation needs multiple clauses, simplify the action surface so less explanation is needed.
- Section headings should feel like natural wayfinding, not database table names. Use Players with a subordinate Viewers section, as specified in the [Players contract](ai/PLAYERS_CARD_CONTRACT.md).
- Use human-readable names in player-facing controls and messages. Do not substitute raw device or operation IDs when a friendly name is unavailable. Optional diagnostic reports may include only the identifiers allowed by the recovery privacy contract.

Examples illustrating the spirit, not authorization to remove established role, turn or recovery information. Apply current surface contracts and explicit approvals before changing existing copy:

| Before | After | Why |
|---|---|---|
| `Role: both players` | Fold into Players & Viewers section: "You are both players" | Remove label-colon pattern; use natural first-person phrasing |
| `Active turn: 1 · Player 1 · 3 move(s)` | Convey through board turn indicator styling + "your turn" / "their turn" chip on player rows | The board already shows whose turn it is; the text line is system telemetry |
| `No pending join requests` | *(show nothing)* | Narrating emptiness adds noise |
| `Connected` / `Disconnected` text chips | Green dot / gray dot with aria-label | Use visual state, not text |
| `Live sync is recovering. The board is showing the last authoritative state.` | `Reconnecting. Your board will update shortly.` | Describe the player's experience, not the system's internals |
| `Sync failed. <raw error message>` | `Something went wrong.` (log error to console) | Error details belong in dev tools, not the player's screen |

## Vertical Rhythm Principle

- Within a repeated UI record, vertical spacing should be owned by the parent stack rather than by individual child rows.
- Titles, metadata, sub-records, and actions inside the same record should sit on one shared vertical rhythm unless the design explicitly calls for a section break.
- Optional rows must join the same spacing rhythm as always-present rows instead of adding one-off top or bottom margins.
- State changes such as selected, expanded, undone, annotated, or pending should preserve the baseline spacing rhythm unless the state is intentionally introducing a new visual grouping.

## Section Break Rhythm Principle

- Use spacing to express hierarchy with the Gestalt proximity rule: items that belong to the same conceptual section should sit closer together than items that belong to adjacent sections.
- In repeated records, use at least three intentional rhythm levels when needed:
  - within-section spacing for tightly related rows
  - between-section spacing for distinct clusters inside one record
  - between-record spacing for sibling records in the list
- Keep these levels ordered consistently so `within-section < between-section < between-record`, unless a deliberate visual interruption calls for something stronger.
- Section breaks should be container-owned, usually by wrapping each section and letting the parent record define the gap between sections, rather than by stacking ad hoc child margins.
- When reviewing a UI iteration, compare the section-break gap not only against the rows around it, but also against the existing distance between sibling records so the list hierarchy still scans cleanly.

## Horizontal Rhythm Principle

- Within a repeated UI row or cluster, horizontal spacing should be owned by the parent layout rather than by ad hoc child offsets.
- Bullets, icons, labels, metadata chips, and action affordances that belong to the same rhythm should align to shared gutters and column starts.
- Optional leading or trailing elements must not cause sibling content to drift horizontally unless the design explicitly calls for a different hierarchy.
- When a repeated surface mixes primary and secondary content, use stable indentation and stable gutters so scan paths remain consistent across siblings and states.

## Adaptive Layout Principle

- Responsive behavior should not be treated as simple shrinkage. As viewport size changes, components may reposition to more appropriate zones when that improves comprehension or focus.
- Wide and narrow layouts should each feel intentionally designed. The narrow version is not a compromised afterthought.
- When a surface changes position across breakpoints, the spec should name both placements explicitly.
- Use overlay, reserved-zone, inline, and blocking patterns intentionally:
  - reserved zone when feedback should stay present without disturbing surrounding layout
  - overlay when feedback should sit above content without consuming layout space
  - inline when feedback belongs directly to a nearby form or record
  - blocking surface when the player must act before continuing
- If a UI element changes from inline to overlay or from one region to another across breakpoints, define that behavior in the spec rather than leaving it implicit.

## Spacing Ownership Rule

- Prefer container-managed `gap`, padding, grid tracks, or flex spacing as the default source of layout rhythm.
- Avoid stacking child-specific margins on top of container spacing inside repeated records, because those local adjustments tend to drift apart as optional content and stateful controls are added.
- If a child needs an exception, treat it as an explicit hierarchy break and document why it should not follow the shared rhythm.
- During review, check whether spacing is being defined once at the container level or being recreated piecemeal by descendants.

## Layout Stability Principle

- Transient feedback must not cause avoidable layout snapping, shell reflow, or perceptual "jumping" of core play surfaces.
- Alerts, banners, confirmations, and live-status updates should appear in surfaces designed to absorb them gracefully.
- Replacement and dismissal transitions should feel composed, not like content abruptly collapsing out from under the user.
- When a state change could affect layout, prefer shell-owned regions or overlays over injecting content into fragile interior stacks.

## Repeated Record Grouping Rule

- When a record mixes informational content and controls, treat those as separate sections even when they appear inside the same card or list row.
- Keep the internal rhythm of the informational stack and the controls stack consistent within themselves, then use a slightly larger section break to show the conceptual handoff from "what this is" to "what you can do here."
- Do not let action controls float on the same spacing cadence as descriptive metadata unless the controls are intentionally being presented as peer content rather than follow-up actions.
- Apply the same grouping logic across cards, side panels, flyouts, and inspector rows so interaction affordances feel predictably attached to the content they act on.

## Mobile Screen Real Estate Principle

- On narrow mobile layouts, shared shell routes should use the smallest safe outer gutters that preserve readability and tap comfort.
- The home page should follow the same screen-real-estate maximization rule as the game page instead of reserving extra horizontal chrome by default.
- When we tighten mobile gutters for one primary shell route, treat that as a shared shell principle and document whether sibling routes should inherit it.

## Writing Principle

- Avoid em dashes and semicolons. Prefer commas, colons, or separate sentences, choosing the form that reads most clearly.

## Feedback Surface Principle

- Feedback placement must match urgency and required action.
- Style messages with a color that corresponds to their state: errors red, successful results green, and pending or informational messages neutral. Use clear wording and indicators as well, maintain sufficient contrast, and never imply success with color before a check completes.
- Use lightweight, non-blocking surfaces for confirmations and informational updates.
- Use stronger, more persistent treatment when there is user risk, system degradation, or another participant is waiting on a decision.
- Notifications should have a stable and predictable home in each viewport mode.
- Interactive notifications must have clear focus behavior and dismissal rules. Non-interactive notifications should not steal focus.
- Do not use the same visual weight and placement for every message type. The shell should distinguish ambient updates, actionable requests, warnings, and blocking approvals.

## Hover Capability Principle

- Button and button-link hover styling must be gated by `data-hover-capability="hover"`.
- Treat hover styling as progressive enhancement only and do not make required behavior depend on hover availability.
- When adding new interactive hover affordances, verify that non-hover and touch devices preserve the same required behavior without hidden-only states.

## Input Action Principle

- Buttons inside inputs use the shared `renderInputAction` component and `.input-with-action` layout. Keep them text-only and subtle, with a visible keyboard focus state and a usable touch target. Reserve their actual width so they never overlap entered text or extend beyond the field.

## Modal Principle

- Provide an accessible close button (×) in the top-right corner instead of a separate Cancel action for ordinary dismissal.
- Ordinary overlay cards and modals close on an outside/backdrop click or Escape. A click inside the dialog or a drag that starts inside must not dismiss it.
- Strictly blocking overlays are the exception: when access to the underlying page is not allowed until a required decision is resolved, outside clicks and Escape must not bypass that decision. Provide an explicit permitted action or exit. Dimming or temporarily making the background inert does not alone make an ordinary modal strictly blocking.
- Keep the close control available in full-screen mobile dialogs, where there is no outside area to click.
- Keep keyboard focus inside the open dialog and restore focus to its trigger on dismissal. Preserve the underlying page and navigation state.

## Motion Principle

- Motion should communicate causality, feedback, and state change without adding churn.
- Favor short, confident transitions over flashy flourishes.
- Use the shared three-piece loading cue in the affected control or component. Keep the label readable and the layout stable; pair motion with meaningful status text, and show a static status when reduced motion is requested.
- Pressed-state feedback should feel immediate. Release-state feedback should resolve as one short, coherent animation.
- Animate changes in a surface’s size smoothly, including content appearing, disappearing, wrapping, or switching forms. Use a short, interruptible transition from the current size; preserve focus, readable text, scrolling, and viewport bounds. Avoid abrupt height jumps and blanket transitions on every property.
- Animations that change layout should protect readability while moving.
- Motion across related surfaces should feel synchronized when they are part of the same interaction.
- Respect `prefers-reduced-motion: reduce` by disabling non-essential animation and preserving comprehension without movement.

### Game action loading feedback

Judge loading by the first intended visible effect, not by the lifetime of the request. If a game-page action produces its local or optimistic effect by the next paint, show no loading treatment. If the effect is delayed, pulse the CTA that initiated it. When that delayed action can change the currently displayed board snapshot or its legal/interactable state, also run the loading treatment around the board border. Stop both when the intended effect becomes visible.

Durable confirmation is a separate phase. A locally initiated board change that is already visible stays quiet for five seconds while confirmation is pending. At five seconds, start board-border loading without restoring the CTA pulse. At fifteen seconds, keep the board treatment and add one deduplicated polite status message. Clear both on confirmation, rollback, or definitive failure. Waiting for another player to approve a confirmed request is a durable human-waiting state, not loading.

Loading state is operation-scoped and tokenized. Concurrent or repeated actions cannot clear one another, and route or account changes retire stale feedback. The CTA and board region expose `aria-busy`; animation cannot be the only signal. Reduced motion replaces the pulse and spinning border with static pending treatments. Loading decoration never changes board geometry, captures input, causes a surrounding rerender merely to start, or displaces focus.

## Righelt Visual Identity

- Righelt's core brand colors are the player colors: `red`, `blue`, and `purple`.
- These colors should be reused intentionally across the shell so the product feels cohesive rather than arbitrarily themed page by page.
- Build supporting palettes around those core hues with calm neutrals and restrained complementary accents.
- Use those colors consistently enough to form memory, but not so aggressively that every surface feels saturated or competitive.
- Use color to reinforce identity and meaning, but never as the only carrier of meaning.
- Backgrounds, gradients, texture, and atmospheric effects should be subtle. They should make the page feel alive and pleasant without competing with gameplay.
- Prefer layered, low-contrast atmosphere over flat emptiness: faint gradients, soft depth, and restrained loading treatments are welcome when they support calmness and legibility.
- Loading states, chrome, shells, and notifications should feel like members of one family: consistent corner language, depth language, emphasis rules, and typography rhythm.
- Avoid default framework-looking surfaces. If a component looks like unmodified generic UI, treat that as a design smell and decide what makes it unmistakably Righelt.

## Modern Feel Principle

- "Modern" for Righelt means clean, fast, and intentional, not interchangeable.
- Prefer a small number of well-defined visual ideas repeated consistently over a grab bag of trendy effects.
- Polished surfaces should feel lightweight and game-friendly, similar in usability spirit to the clearest casual game products, while still expressing Righelt's own brand.
- Avoid bootstrap-like sameness: default cards, buttons, alerts, and forms should be treated as unfinished until they carry Righelt's own spacing, emphasis, and feedback language.
- Small pleasant details matter when they do not distract: subtle hover depth, restrained piece-setting cues, quiet background atmosphere, and confident transition timing can all contribute to a memorable shell.
- Personality should never come from noise. If an effect competes with turn-taking, move comprehension, or decision clarity, it is too much.

## Sound Principle

- Sound is optional enhancement, never a required channel for understanding app state.
- Use sound sparingly and only where it meaningfully improves clarity, responsiveness, or delight.
- High-value candidates include:
  - piece placement or commit confirmation
  - incoming move or turn handoff
  - incoming participant request or approval-needed state
- Different event categories should have distinct tones, but the palette should stay small and recognizable.
- The sound palette should feel deliberate and branded, not like a bag of unrelated stock effects.
- Sound must always be paired with visible feedback.
- Provide a clear path to mute or disable non-essential sound if sound is introduced.
- Avoid novelty sounds, repeated ambient loops, or dense sound layering that would make the shell feel noisy or gamey in a cheap way.

## Accessibility Principle

- Meet modern accessibility expectations by default: sufficient contrast, visible focus states, keyboard access, touch-safe targets, semantic announcements, and reduced-motion support.
- Do not rely on color alone to communicate meaning, role, status, or urgency.
- Interactive surfaces that require action must have clear focus order and keyboard behavior.
- Notification semantics should reflect whether the content is informational, status-only, or action-requiring.
- Visual polish must never compromise readability, contrast, or control discoverability.

## Spec and Planning Rule

- UI-touching feature and bug tickets must make the intended user experience explicit before Eng Planning begins.
- PM, UX Designer, and Architect should each ask proactive questions inside their domain to pull unspoken intent out of the human's head.
- The default path is text-first clarification: ask focused questions and turn the answers into explicit UX decisions before asking for any reference artifact.
- Do not ask the human to create new mocks for ticket planning.
- If the referenced UI surface is ambiguous, ask for a screenshot of the current product as a fallback so the exact existing surface can be identified.
- When screenshots or other reference artifacts are needed, attach them to the backlog repo.
- If the intended experience depends on viewport-specific placement, animation feel, branding treatment, or sound, those details belong in the ticket spec and eng plan, not only in chat.

### Simple account edits autosave

Save lightweight account fields automatically after a short typing pause or on blur. Show Autosaves, Saving…, Saved, or Not saved in the field's inline action position. Use the shared three-piece cue while saving and state-appropriate text colors. Keep input and focus stable, serialize writes so the latest edit wins, and preserve drafts after errors with Retry and an explicit discard option. Credential changes remain deliberate submissions.


### Make new passwords easy to verify

Show newly chosen passwords by default during account creation and password changes, with an accessible Hide control. Help people catch typing mistakes before they commit a password and risk losing access. Sign-in passwords remain hidden initially, with Show available.

## Playful, physical, coherent game experience

Righelt should feel playful, thoughtfully designed, and unmistakably like a game. Visuals, motion, sound, language, and interactions work together to make play tangible and enjoyable while preserving clarity and ease of use. Preserve the rationale behind preexisting interaction, layout, spacing, alignment, and responsive decisions.

## Boundaries
Ship independently of T-108 login; preserve guest play. Keep account gates, migrations, and account policy in T-108. Keep original board geometry, controls, and mouse/touch input rules. Exceptions: supply markers use their owner's piece color, the legend uses the selected piece owner or active player color, and action-specific sounds. Defer refresh-added Explain/expanded help and changed confirmation behavior to T-118. Keep results/rematch flows. Bypass the placeholder tutorial; T-009 owns the real interactive lesson, T-117 character-hosted instruction. Do not describe the placeholder as implemented interactive teaching.

## Visual system
Keep the selected vector logo unchanged as a quality benchmark, not a shape template for every component. Faithfully translate approved intro references: warm ivory, generous spacing, rounded primary actions, restrained shadows and small red/blue corner accents. Use reusable buttons, icon controls, alerts, headings, metadata/participant rows, cards and modals. Avoid boxes inside boxes; use spacing before borders. Self-host Google Fonts OFL Manrope. Primary actions follow the user's affiliation, red when unknown, never the logo's animated turn. Strengthen the background grid and derive its cell scale and origin from the rendered logo motif, recalculating on resize.

Keep Continue playing / Start / Other games. Restore established card placement, alignment, reserved optional row heights, pagination and natural document scrolling. Remove fixed-height nested scrolling. Use small integrated illustrated opponent choices and an intentional Friend icon. Restyle game surroundings while keeping swipe panels and Board / Players / History tabs. Replace Join/Invite and Participants bullets with structured lightweight rows. Keep forward transitions and reverse Back/browser Back transitions with focus and scroll restoration.

## Opponent stories
Keep exact approved story copy and three scenes per opponent. Plain artwork areas and substantial outer negative space must match the card color exactly; crisp selective edges and continuous wall/tablecloth space, not generic feathered fades. Intro is a modal over an obscured inert board. Full story stays fixed. Three-second cycling continues through hover and focus; deliberate left/right caret or keyboard actions stop automatic cycling for the visit; reduced motion is manual. No numeric or pause/resume controls. Carets have accessible names and touch targets.

Show each opponent on first play even when ready. Never force watching all images. Play stays disabled until actual runtime readiness. Retry on preparation failure. Close before Play creates no match. Guest seen-state is local; optional account integration supplies account persistence. Player clicks open computer stories or minimal human profiles. Reopened stories do not pause games.

Offer Babs, Tau and Horus with one current computer model. New games, branches and rematches use that model automatically, without a model comparison menu. Existing games keep their saved model until their owner explicitly updates it. Preserve older model assets and recorded proof. This approved workflow does not establish candidate strength or release readiness. Provenance: D22 in the feedback decision index.

In Players, the computer name opens its story and the separate status badge opens computer controls. Revisited stories stay with the captured match, return focus to their opener, and show the match status rather than new-game preparation. They offer Return to game and, after confirmed completion, View result; they never start another match or pause the current one.

## Sound
Wooden-tabletop palette; sound defaults ON unless explicitly muted. Visible lightweight shared-header toggle, independent of login. Remember the device choice, respect browser restrictions and any available explicit no-sound preference. Reduced motion is not mute.

Distinct physical cues: light lift/tick for selection; softer tick for preview; gentle release for cancellation; crisp clack for committed placement; distinct removal contact for captures; differentiated turn/result cues; restrained game-entry and introduction cues. Hover is silent. Deliberate click, tap, or keyboard preview gets immediate feedback. Do not duplicate cues on renders, acknowledgements, reconnects or selection restoration. Immediate tactile placement feedback is deduplicated against acknowledgements. Result cues require confirmation and belong to the eligible result card opening, not its receipt, replay or reconciliation. A result deferred by a dialog or background state sounds once when the card actually opens. Explicit View result intentionally replays it. Hidden pages, initial loads, ordinary buttons, logo and image cycling are otherwise silent; never replay missed sounds.


## Review refinements: integrated, playful surfaces

- Artwork belongs to its component: use true transparent negative space or an exactly matched plain surface, preserve intentional crisp edges, and avoid rectangular backgrounds or feathered disguises. Apply this consistently across every opponent, scene and choice illustration.
- Use angular clipped corners prominently on cards and sections, selectively accented in red/blue. Colored accents meet the component edges. Soft primary buttons and restrained modal surfaces provide contrast without nested boxes.
- The aligned background grid recedes with distance from the logo. Preserve the approved wordmark itself.
- Remove implementation language and raw identifiers from normal play. Keep copy that helps players choose, understand waiting or recover, or adds friendly brand atmosphere. Explain consequences, not internal mechanisms.
- Audio follows the visible action immediately, including local placement before server acknowledgement. Deduplicate by action identity; rejection remains visibly recoverable. Preserve deliberate mute, silent replay/background behavior, and silent hover. Built-in-speaker timing is the review baseline.
- Invitations state their recipient purpose: red/blue for an open playing seat, purple for viewing. Merge players and invitation actions. Friend creation opens a dismissible Invite modal; copy confirms success without closing it. Recipient intent never replaces server authorization.
- Introduction scenes rotate every three seconds; hover/focus stay silent and do not pause, manual carets or deliberate keyboard actions stop cycling for the visit, and reduced motion stays manual.
- Board exceptions include lighter player-color hover and breathing room around coordinates, in addition to supply ownership color and sound. Preserve game geometry and established mouse/touch rules. Commander ideation is separate until approved.

Latest section baseline: use red top-left and blue bottom-right clipped-corner accents consistently across sections, superseding selective section accents. Preserve clear content and controls; iterate from this shared treatment.

## Layered playing surfaces, October 2026 review

Righelt should feel playful, thoughtfully designed, and unmistakably like a game. The selected Layered playing surface reference now guides this pass: pronounced ivory stone grain, angular silhouettes, exposed layers and tactile depth on both sections and playable cards. Large sections may have stepped edges; cards use simpler four-corner cuts. Supporting rows remain flat. Depth is an outside edge and contact shadow, not a dark inset band. Keep text and artwork clear, and preserve established alignment, ordering and board interaction rules.

Home sections alternate red/blue accents. On game pages, only the Board has colored corners: both top corners match the current player to play, both bottom corners use the opponent color. Other game sections remain neutral. The background grid aligns with the selected logo and remains visible everywhere, with greatest emphasis near the upper left. The logo remains unchanged.

Interaction backgrounds are quiet washes, never large saturated fills that compete with pieces or illustrations. Use outlines for emphasis and retain clear keyboard focus. Images belong to their surrounding component, using transparent negative space and crisp contours. Start uses simple character portraits, and Friend uses red/blue hands and pieces in the same faceted style. Full scenes belong to introductions.

CTA icons use familiar concepts expressed through Righelt's clipped and angular construction. Share one vector family and consistent weight; retain labels on primary actions and accessible names on icon controls. Keep texture and bevel out of small icons. Use the shared three-piece cue for pending operations. Size changes should be short, interruptible and preserve focus, scrolling and viewport bounds. Reduced motion removes movement without implying muted sound.

The latest carousel rule supersedes hover/focus pause: cycle every three seconds, continuing through hover and mere focus. Deliberate keyboard or caret input stops cycling for the visit; reduced motion is manual.

The current sound contract below owns movement cues and unseen-update reminders. Its 60-second focus-return retirement rule supersedes both the earlier 30-second stop-on-refocus timing and the later refocus-retains completion rule.


### Final first-pass interaction polish

Hover and focus alone are silent. Deliberate navigation can have distinct forward/back cues. See the current sound contract below.

Use restrained perspective and moving shadow for story artwork changes, with fixed readable copy. Reserve status space for brief confirmations and retain keyboard focus through asynchronous work. Let peripheral utilities reveal labels without competing with play. Background texture remains static under the October 7 decision below. Its geometric alignment must remain stable.


## Login integration after prerequisite merge (2026-10-04)

Login PR #112 merged at `67d9a6a7ccbceb2550e3bde630689ca736fcfdde`. UX PR #120 has been rebased onto that actual main revision. The independent guest foundation remains usable with accounts disabled. When accounts are enabled, T-108 owns the upfront account requirement, including self-play. This supersedes any reading of the earlier independence rule that would bypass the merged account policy.

Apply the shared Manrope, ivory stone surfaces, quiet text controls, affiliation-aware actions and angular close/account icons to sign-in, account creation, password change, Account and public profiles. Account is a compact header icon with an expanding label. Phone dialogs remain fullscreen, larger dialogs centered. Preserve all approved T-108 form behavior, autosave, delayed guidance, password visibility, gesture protection, session generation fencing and current public names. Public profiles stay minimal.

Combine account ownership with unfinished-game filtering before home pagination. Retire invitation feedback, pending copies and sound reminders on account changes. Preserve self-play intent through sign-in. Adapt browser checks to Friend and the combined Players section without weakening account or multiplayer assertions. Production activation and physical-device acceptance remain separate.

### Confirmed results and another game

A result represents the acknowledged game outcome, never a pending local move. An observed authoritative finish remains eligible for the page lifetime and opens once when its game is current, the page is active, and no dialog or deliberate History selection owns the surface. Backgrounding, reconnecting, or visiting Home or another game defers rather than consumes it. Deliberate History keeps its selected turn and offers a dismissible notice plus View result; it is never replaced by automatic completed review. Reload and cold completed hydration remain quiet. Explicit View result intentionally replays the result presentation, while board replay never does. If an acknowledged undo reopens the game, retire stale result ownership and restore the playable board; a genuinely new finish is eligible again. Review game selects the decisive turn and moves focus to History, including delayed rendering during an input gesture. History selection preserves the last valid board until its requested position settles; communicate pending work through the existing Board cue or inline pulse rather than explanatory loading text.

Play again offers a deliberate opponent and side choice, with the opposite side selected by default. Friend starts a fresh invitation and never forces the former opponent into another match. Self-play retains its chosen starting side through reloads. Unavailable trained opponents remain disabled. Closing the dialog or changing accounts cancels pending continuation. The optional creation-side field defaults to red for existing clients and changes no game rules.

### History destruction timing

History animations match the timing of actual removal in live play. Attribution explains which move caused a destruction; it never moves the removal animation to that move.

“Show me again” preserves every supply cut, restoration and repeated cut, with destruction animated only when live play finalized it. Selecting a move shows its supply-cut and pending-destruction state, including pieces awaiting turn-end settlement. Immediate no-retreat destruction is the exception: animate it on the move where it actually happened. Selecting a completed turn animates its turn-end destructions only, then leaves static destroyed markers. Repeat that animation on deliberate turn reselection, never on refresh or layout changes. Respect reduced motion while preserving the same final state and accessible meaning.

The attribution and inspection contract is recorded in [Web app spec §7.1](RIGHELT_WEB_APP_SPEC.md#71-destruction-attribution-and-inspection).

### Account settings and player identity

Settings belong in a stone-cut side flyout that leaves the game usable on wider screens and fills the screen on phones. Sign-in and account creation remain modal. Settings and password changes share the account surface, branded action icons and player emblem. Keep credential behavior and session fencing unchanged.

Player names are quiet text controls: display name first, username smaller underneath. Expand brief public details directly below the name, rather than opening a separate profile modal. Preserve the expanded player and focus during live updates. Each account, guest and computer uses a deterministic multicolor angular emblem keyed to stable identity: canonical username for accounts, identity ID for guests and computer profile for computers. The decorative emblem is independent of seat, display name, current turn and temporary control. Names and accessible affiliation remain authoritative. Prefer one expanded row at a time for this pass.

### Preserve place when opening an overlay

Opening, changing, and dismissing a dialog must preserve the background page's scroll position. Move focus into the dialog without scrolling the page, then return it to the triggering control without moving the viewport. An overlay is an interruption within the current place, not navigation to a new place. Decorative layers must not create scrollbars. Keep real scrolling available when content exceeds the viewport.

Hide Continue playing once loading confirms there are no unfinished games. Group Board labels by meaning: Commander with Command line, Supply point with Supply line, and Group strength as a standalone peer. Keep each family together when the layout stacks, align parent and child text on one shared icon/text grid, and collapse an absent child instead of reserving a blank row. Previous turn is a separate contextual row, not a member of either network family.

Use the same compact presence indicator on home cards and player rows. Keep the display name primary and the username quiet underneath. Opening a profile expands its row rather than wrapping the surrounding controls. A prepared player invitation appears in the vacant seat as Awaiting player, without claiming it has been delivered.

Navigation sound follows both route cover and reveal phases with matching easing and a silent covered hold. Keep the reduced-motion cue independent from animation. All close icon controls use the same lightweight branded cross and 44px target. Section headings share Manrope and a single weight token. All four Board corner accents are thin, with the top pair in the current player's color and the bottom pair in the opponent's color. This supersedes the earlier thick-top rule.

The current navigation sound experiment is a soft unpitched swoosh rising on entry and falling on exit, following the swipe. This is separate from the wooden palette for board interaction and remains open for a later focused sound-design pass.

### Consistent perceived loudness

Balance cues by perceived loudness, not identical gain values. Broad noise, bright frequencies, longer durations, and repeated pulses can sound louder than short wooden ticks at the same peak level. Treat the accepted board cues as the reference. Keep navigation swooshes at a similar or quieter perceived intensity, with smooth onset and release. Validate the balance by listening across the actual flow, including both swipe phases, and refine with real-device feedback. The current swoosh gain was reduced from .055 to .017 (about 10 dB) as the first listening adjustment.

Flyout placement owns its motion direction at every width. Open and close through the actual attached edge without shrinking the surface into a different axis. Fullscreen phone account settings enter from below. Modal cards are fixed to the viewport, lock background scrolling, and release a shared nested scroll lock on close. Route entry preserves its transition through pending hash navigation. Section height animation applies only within the same page, never between unrelated home and game sections. Navigation sound follows both cover and reveal phases using the same easing, with silence while covered.


### Align by meaning

Group an identity's emblem, display name, secondary username, and connection state together. Use a larger gap to separate that group from role or seat labels. Keep presence beside the name rather than at the opposite edge of a panel. Empty states reserve the emblem space and align with name text. Expanded details align with that same text. Shared rows and icon actions should preserve these relationships across widths, long names, missing values, and live updates.


### Overlay surface and scrolling contract

The shared modal surface owns its stone decoration and persistent close control. A single padded inner viewport owns content scrolling. Never let decorative layers create scrollable overflow. Compose artwork and copy together using the available width and height. Use a generous side-by-side composition on wide screens and a stacked composition on phones. Keep the primary action visible on first opening at common default-zoom viewports. Bound the scrolling viewport and preserve the scene aspect ratio. Reserve real space below the last action and around clipped corners. Short screens, enlarged text, and longer copy may require inner scrolling, but all content and actions must remain reachable without scrolling the background. Test both fitting and overflowing content, resize while open, and scroll restoration after dismissal. Apply this structure to new overlays rather than adding opponent-specific overflow patches.


## Current sound contract (October 5, supersedes earlier hover experiments)

- Hover, pointer sweeps, focus alone, logo animation, and automatic story cycling are silent. Sounds follow deliberate clicks, taps, key presses, or genuine new game events. Do not reintroduce the previous 200 ms hover rustle.
- Piece selection uses a light wooden tick, deliberate destination preview a softer cue, deselection a release, and moves/captures/turns/results distinct tabletop cues. Never announce rejected actions as successful. Local feedback and server acknowledgements must not duplicate each other.
- Entering/leaving a game uses a quiet unpitched swoosh in two phases, matched to the cover/reveal durations and easing, with silence during the covered hold. Exit reverses the direction.
- Deliberate section pagination uses a quiet forward/reverse page cue when a successful page change starts. Initial loads, refreshes, failed requests, and unchanged pages are silent. Reduced motion still permits the cue.
- Flyouts have paired entry/exit cues on actual user-requested opening/closing, including Account settings. Content refreshes, page changes underneath, and responsive repositioning do not replay them.
- Story opening/closing and History browsing/returning use paired forward/reverse cues. Automatic scene changes stay silent. Confirmed undo has a return cue, pending or rejected undo does not claim success.
- Ordinary cues require a visible, focused page. The unseen-update chime below is the explicit exception. Movement cues follow actual visible presentation of each acknowledged opponent move, including confirmed playback. Receipt arrival alone must not sound like a piece has already moved. Do not duplicate the same movement on acknowledgement or repaint.
- Genuine unseen updates use the shared prominent update chime once per batch. An update first arriving while the app is inactive starts the cue and reminder episode; returning from inactive to focused and visible retires that episode without requiring live Board review, and later History/Players rendering cannot resurrect it. A separate unseen batch created while the app is already active but the live Board or pending playback is not viewed may remind every 60 seconds through History/Players until active live viewing completes or another retirement boundary is reached. Switching among Board, History, and Players while already active does not by itself mark that batch seen. Coalesce additional updates. Muting, leaving the game, account retirement, and disposal also end the reminder episode, and unmuting does not resurrect it. This 60-second cancellation rule supersedes D07's earlier 30-second refocus-retains, mute-pause, and game-exit-retain behavior. Respect browser playback restrictions and never queue stale blocked cues. Hydration, duplicate delivery and reconnect without new moves never start a batch. Provenance: [D07](UX_FEEDBACK_AUDIT.md#october-29-to-november-1-decision-index).
- Sound defaults on, respects saved mute and browser playback restrictions, and never queues stale blocked cues. The shared header toggle works without login. Reduced motion does not mute sound.
- Balance perceived loudness against the accepted wooden cues. Swooshes and brighter/longer noise may need lower gain. Every source ends and disconnects. Sound supplements visible feedback.

## Section spacing contract

Sections use balanced top and bottom content insets. Internal rhythm comes from shared gaps, not accumulated trailing margins or empty placeholders. Hide empty feedback/followup rows; do not reserve invisible space beneath the final action. Preserve responsive readability and stone corner clearance. Empty identities use lightweight greyscale icons in the same icon slot as occupied identities.


## Integrated artwork is the standard for every image

Artwork is part of its surrounding component, not an inset rectangle with softened edges. Scenes occupy their intended card space generously. The component's plain surface continues into substantial negative space within the scene, using exact surface color or clean transparency. Preserve crisp selective edges, coherent scene props across story frames, and the established scale. Do not shrink artwork into an isolated vignette to solve layout overflow, or use feathered halos to disguise a rectangular image. Solve overflow through the shared content viewport, responsive composition, and balanced spacing. Character-only Start illustrations are intentionally simpler but follow the same integration rule.

Friend artwork uses hands and an inviting tabletop, without human faces or animal characters. Preserve the large integrated scene treatment. Empty-viewer iconography uses quiet unoccupied-group outlines, never a slash or prohibition mark.


## Stable surroundings, current-state guidance, and blocking invitations

Nested loading must not remount or animate the surrounding section title, navigation, or open flyout. Preserve stable section identities and cached content during refresh. Animate the changing content only. Tests must retain actual DOM references across refreshes and verify focus and open-state continuity, rather than only checking identical text afterward.

A player request awaiting approval keeps the invitation surface at the top. The game remains visible as a strongly subdued preview, inert to pointer, touch, and keyboard input. Approval removes the gate. Do not offer duplicate join actions or suggest the pending requester can interact with the game while it remains blocked.

Notices inside an existing surface use an unboxed status marker, text, and clearly grouped actions. A standalone notice can own one cut surface. Avoid rounded pastel alert boxes nested inside stone panels. Shared components own padding, empty-state collapse, and spacing between messages and actions. Test both empty and populated messages so hidden content cannot reserve accidental space.

The legend explains only the current board visualization. Commander and Supply point stay present and retain their independent inspector affiliation colors. Path samples appear beneath their own parent only when their paths are drawn, using the separate semantic styles in the [legend contract](RIGHELT_WEB_APP_SPEC.md#independent-board-legend-inspection). Group strength appears only when an actual group-strength badge is visible, not merely when highlighted group members exist. Previous turn occupies a separate passive contextual row only while the wash is painted. All rows share one 24px icon track and flexible text track, with icons aligned to the first line of wrapped text. Content-driven height, enlarged text, focus paint, and forced-color samples must remain clear of the Board's painted corner cut. Legend changes resize the section smoothly, including interrupted transitions.

Artwork that includes gameplay uses the current Righelt board and piece vocabulary: clipped unit pieces, the stepped commander with its open horizontal center, and the angular supply-point arch. Use the shared piece-symbol source and rendered board as references. Avoid generic checker discs. Preserve the characters, scene continuity, large composition, and surface-integrated negative space while updating the game details.


Overlay scrollbars belong inside the clipped surface. Keep an inset scrolling viewport clear of all angled corners, with quiet native scrollbar styling, persistent close controls, and one scroll owner. Preserve this geometry at browser zoom and short viewport heights. Recompose wide introductions with art beside copy, preserve generous scene scale, and allow needed content scrolling at high zoom rather than shrinking illustrations into thumbnails.

Friend's Start card uses the animated hands. Its narrative overlay expands those hands into a welcoming Righelt board and tabletop scene, without full human figures or animals. Animal characters are exclusive to computer opponents. Illustrated supply points always occupy opposing corner squares, never interior squares.

Commander windows match the square's current fill but are opaque. Move-preview and command/supply paths and center dots must not show through, including ghost and selected states. Keep opacity on the colored piece body, not its cutout fill.

Immediate local move feedback is tactile input feedback. A result cue requires an eligible presentation of a confirmed terminal transition. Rejected optimistic finishing moves must not sound like a win. Receipts, socket updates, HTTP reconciliation and Board replay stay quiet so result entry owns one cue. Account focus restoration uses preventScroll, matching the shared overlay contract.

Shared piece stacks own their elevation above paths. Individual commander masking must preserve the stack's internal underlay/top order. Browser coverage exercises both ordinary commander previews and a commander pushed beneath a unit. Pending approval has one accessible foreground status, never a duplicate notice in the inert preview.

### One owner for panel movement

A transformed panel strip owns its horizontal position. Its clipping viewport must not also scroll horizontally through focus or `scrollIntoView`; use non-scrollable clipping, with vertical scrolling inside the active panel. Regression checks exercise real panel actions and accidental programmatic scroll offsets. Overlay scroll assertions begin after the home surface is mounted and its loading placeholders settle, so an earlier hydration layout shift is not mistaken for modal movement.

### Texture must not compete with interaction

Keep static decorative grain as a pre-rendered, lossless alpha tile rather than recomputing procedural filters across every surface. Preserve the original SVG as the editable source. Rebuild `stone-grain.webp` with `scripts/render-stone-grain.mjs` through the resource supervisor (requires Chromium and `cwebp`). Keep surface colors, grain scale, motion, and transparency unchanged. Evaluate rendering performance as well as appearance when adding decorative effects.

### Respect component ownership during updates

A parent refresh may update a component's inputs, but must not delete DOM owned by its mounted renderer. Preserve mini-board children and runtime attributes when patching home cards, then let the preview controller repaint changed state. Test unchanged refreshes and subsequent data changes, not just first mount. This also preserves the stable headings and controls surrounding nested updates.

Initial section population uses its natural height. Animate size only between two populated states on the same page, and honor explicit no-animation renders and route transitions. Content must not spill beyond a collapsed decorative shell during initial game entry. Regression evidence should inspect the transition itself as well as the settled screenshot.

Decorative geometry should only change when its measured inputs change. Nested content updates, equal-size logo replacement, and no-op resize events must not rewrite the full-page grid. When scrolling changes only the origin, preserve its pitch and path. Regression checks should cover unchanged updates as well as real responsive realignment.

Decoration must not delay deliberate actions. The background grid is static for this pass, following the October 7 decision. Preserve its logo alignment, corner emphasis, quieter center, mask and line colors at fixed opacity 1. This supersedes the requested breathing cycle and its stepped implementation. Controlled Linux WebKit measurements found that multiple animated grids added substantial frame-stability delays. Static rendering removed that additional cost. Any future motion must first demonstrate equivalent responsiveness with multiple pages open, and respect reduced motion and inactive pages. A new wrapper, canvas or animation scheduler is not inherently faster.



### Introduction fit and quiet hover

Opponent introductions should expose their Play action without scrolling at common default-zoom laptop, tablet, and phone sizes. Recompose wide introductions with artwork beside copy before reducing scene prominence. On narrow screens balance artwork height, readable fixed story text, and action spacing. Never crop important scene content to make a dialog fit. High zoom, enlarged text, and genuinely short viewports retain the single inset scrolling viewport and persistent close control. Tests inspect the initial action position without scrolling it into view, then separately test real overflow and resizing.

An illustration must end intentionally inside its component. Props, sleeves, and other foreground elements must not be arbitrarily sliced at an inset image boundary. Use complete crisp silhouettes and clean transparent negative space so the actual card surface continues into the scene. Do not hide a cutoff with feathered masks or shrink the scene into a thumbnail.

Hover intensity follows the control's role. Lightweight inline text actions, including ending a rush, use the same quiet surface token as icon controls. They must never inherit the saturated fill or shadow of primary CTAs merely because they are buttons inside a panel. Keep readable text, clear focus, and silent hover. Test the actual composed page so broader selector overrides cannot bypass this rule.


### One utility system and source-linked overlays

Keep sound immediately to the left of Account in one header control group. Account stays visible when signed out and opens sign-in. Authenticated Account opens settings. When account service is unavailable the visible control is disabled, without blocking browsing.

Account, Scenarios, and Debug share the cut-stone utility surface, consistent inset scrolling, headings, and lightweight close controls. Opening Account replaces other utilities. Opening Scenarios or Debug replaces Account only after pending settings have saved successfully. Failed saves remain visible and prevent accidental loss. A click on passive main-page space dismisses an open utility. Actionable elements keep their own behavior and do not implicitly dismiss it.

A utility must not squeeze a usable medium-width page into an awkward narrower layout. Reserve side space only when the main content still meets its normal wide-layout minimum. Otherwise overlay the utility while preserving page geometry and keeping header controls reachable. Right-attached surfaces enter and exit from the right, bottom-attached surfaces from below. Fullscreen phone Account settings retain their established modal behavior.

A modal opened from a card or control should grow from that source and dismiss back toward it. Use one shared motion implementation, preserve background scroll and focus restoration, and use the paired opening/closing sounds already defined. A decorative exit copy may finish the visual transition after the real dialog has released its focus trap and scroll lock. Such copies must be inert, hidden from accessibility tools, and removed after animation. Reduced motion removes the transform entirely. If the source is missing or offscreen, omit source motion rather than inventing an origin. Game-entry transitions continue to own motion when Play starts a match.

Geometry acceptance checks wait for actual finite entry motion to finish before measuring the settled component. Keep motion behavior in dedicated tests, including reduced motion, and do not replace completion waits with fixed sleeps or disable effects to satisfy layout assertions. Shared test helpers should distinguish source transforms from deliberately inspected height animations.


### Loading as setting up a game (October 11, supersedes loading swipes)

Loading uses static low-contrast stone placeholders and a small cue of three angular pieces setting down. Do not pulse or shimmer whole surfaces, labels, or the page. Show the available shell immediately. Reserve an uncached board with an empty grid silhouette, never an invented game position. Keep known section titles visible. Unknown home lists reserve at most one placeholder row based on their available container width, including when flyouts narrow the page, so available Start actions remain within reach.

The shared loading presentation owns a 200 ms cue delay and a five-second explanatory threshold, not operation deadlines. Acknowledge and guard deliberate actions immediately. Keep button labels and dimensions unchanged, replacing their icon with the cue or reserving a matching slot for iconless controls. Complete immediately: no minimum dwell, artificial progress or extra animation cycle. Cancel presentation timers when an operation ends or its surface disappears; continuous operations retain their clock through DOM patches. Slow text describes waiting without inventing failure or enabling retries.

Retain existing content, headings, scroll, focus and open flyouts during refresh. Routine automatic refresh stays quiet unless delayed or action-affecting. Reduced motion uses stationary pieces; hidden pages pause the cue. All loading is silent. Affiliation informs cue color, red when unknown, with contrasting pieces on filled controls; color does not imply success.

The game-freeze/recovery stream owns connection state, safe retry, diagnostic disclosure and deadlines. Its [recovery contract](ai/GAME_RECOVERY.md#presentation-and-diagnostics) owns active, visible blocked-wait grace and immediately actionable failures. Hidden time does not count, and tab return starts fresh presentation grace. Retain the board-only sweep and shared cue without copying recovery clocks into generic loading. Retries within the same visible wait do not restart that grace. Shared visual integration uses `data-loading-state="pending"` and an optional stable `data-loading-key`; removal/idle retires the presentation. Recovery sets `data-loading-context="external"` so its own notice timing replaces generic five-second copy. Do not infer recovery or success from DOM appearance.

Outside-click dismissal follows the original event path. An actionable child can be replaced during rendering before the shell receives its click. Do not treat that detached child as a click on passive page space or close an unrelated open flyout.

## Preserve intent through asynchronous work

A player choosing a piece, destination, inspection layer or historical record establishes intent. Background computation, saving, presence updates and routine connection renewal must preserve that intent while its semantic target remains valid. A temporary submission block changes permission to act, not the selected task or its instruction. Never queue a blocked click. Real position, ownership, lineage or account changes still invalidate unsafe intent.

Give immediate pressed and selection feedback in plain language. Distinguish input received, local durable admission and server confirmation. A waiting cue must not claim that a move or result has committed. Slow work belongs to its affected surface, with a stable instruction and responsible actor. Routine recovery should stay quiet until the player has visibly waited. Real authentication, storage and upgrade failures remain actionable immediately.

Preserve native control identity through pointer-down, pointer-up, click and keyboard activation. Equivalent text after a rerender does not prove that the same button, focus or press survived. Decorative motion must not move a target away during a press. When reselecting a list record would do nothing, its selection target becomes inert while independently useful children remain interactive. Active inspection toggles still clear or cycle their selection.

These defaults apply to desktop, mobile and embedded previews. Reuse their shared presentation model rather than reconstructing a weaker small-screen version. Detailed contracts live in [board messages](RIGHELT_WEB_APP_SPEC.md#stable-board-messages-and-inline-actions), [History](ai/HISTORY_PRESENTATION.md), and [recovery](ai/GAME_RECOVERY.md). Provenance: [D01, D03, D05, D08](UX_FEEDBACK_AUDIT.md#october-29-to-november-1-decision-index).

## Identify people and visual roles separately

Prefer actual player names in their affiliation colors. Omit redundant visible Red/Blue words. Retain necessary self-play and invitation disambiguation, with the identifying phrase in the matching color. Keep useful color qualifiers in accessible labels without a special accessibility mode. One anonymous player is Guest. Two anonymous players are Guest 1 and Guest 2, tied to their saved seats. Never rewrite a person's actual name Red or Blue, freeform content, internal side values or raw diagnostics to enforce this copy policy.

The confirmed November 11 viewer-relative naming decision scopes D04 further: use You for the owning human in Home, Players, finished matchups and recorded History/replay. Keep canonical profile identity and accessible affiliation, saved ownership and recorded computer attribution. Self-play keeps its explicit side distinctions. Analysis retains the fixed Red score perspective and colors only the perspective phrase. The rest of its sentence, including your move, stays neutral. See the [identity contract](RIGHELT_WEB_APP_SPEC.md#canonical-player-references-and-accessible-affiliation).

Identity color does not define every semantic role. Supply and command paths, action endpoints, activity states and owner emblems each have their own documented meaning. Preserve non-color distinctions, accessible attribution and independent inspector selections. See [legend inspection](RIGHELT_WEB_APP_SPEC.md#independent-board-legend-inspection) and [Players](ai/PLAYERS_CARD_CONTRACT.md). Provenance: [D02, D04, D11](UX_FEEDBACK_AUDIT.md#october-29-to-november-1-decision-index).

Recorded playback owns the visible Board position. While its layer is present, hide the underlying live command and supply graphics together with their passive legend keys. Inspector buttons retain their selections, affiliation and focus; completion or cancellation restores the normal inspection without reserving blank child rows.

When a structured player identity has a known role, color the player name to that role everywhere it appears, including within History and replay sentences. Keep role meaning available without color and in the accessible name. In self-play, the visible actor name is simply You; put Red or Blue in the screen-reader label unless the color is independently necessary to understand the sentence. Do not color arbitrary proper nouns or infer a role by matching user-authored text.

## Keep feedback above decoration and below modal decisions

Nonmodal notices stay above content, menus, utility rails, mobile navigation, loading borders and the page-transition ribbon. Native modal dialogs and their backdrops stay above notices. Use shared layer roles and inspect ancestor stacking contexts, clipping and transforms. A larger child z-index alone does not establish this order. Notices preserve their controls, focus and incident identity and must not trap focus or make the page inert. See [notifications](RIGHELT_WEB_APP_SPEC.md#13-notifications-and-prompts). Provenance: [D13](UX_FEEDBACK_AUDIT.md#october-29-to-november-1-decision-index).
