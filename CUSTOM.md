# Custom

## Behavior changes vs upstream

- **`HttpsUpgrades` left enabled** (`packages/playwright-core/src/server/chromium/chromiumSwitches.ts`).
  Upstream disables it (PR #27605); we removed it from `disabledFeatures` so Chromium keeps its default
  http→https auto-upgrade. Without it, targets that 302 from https to an http-only host (e.g. OIDC
  downgrade redirects) fail with "site can't be reached". Re-removing this is required after any rebase
  onto a newer Playwright base, since the upstream list will re-add `HttpsUpgrades`.

- **Hover completes the "real mouse" handshake** (`packages/playwright-core/src/server/dom.ts`,
  `_hover`). Some menu libraries deliberately ignore a single teleport `mousemove`: SmartMenus
  (WordPress/Elementor navs) opens hover submenus only after two consecutive
  mousemoves ≤2px apart within 300ms, a stream only physical mice produce. The fork's hover
  moves to the resolved point, then nudges one pixel out and back. Travel-based intent
  detectors (found in production on a global-nav flyout) are stricter still — they ignore
  both the teleport and the nudge, opening only when the pointer enters the element across
  its boundary while producing sustained movement — so hover then re-enters the element:
  it jumps just outside the nearest vertical edge and walks back to the hover point in
  small steps. The short excursion stays within an open menu panel when hovers chain.
  Net effect: hover-revealed menus open for a replayed hover exactly like they did for the
  live user. Guarded by the SmartMenus and travel-gate fixture tests in
  `tests/library/inspector/hover-inference.spec.ts`.

- **Hover inference engine** — the largest customization the fork carries. Recording never produced
  hover steps (upstream only records hovers via its codegen action-list dialog, which the api-mode
  tool doesn't have), so flows like *hover menu → click revealed item* replayed against a hidden
  target and timed out. The engine records a `hover` action only when it provably mattered:
  the pointer was over an element (dwell 300ms/5px, and/or) while new content became visible
  (`MutationObserver` on the document plus every open shadow root encountered; visibility evaluated
  one `requestAnimationFrame` after the mutation batch), and the next committed action's target is
  inside that revealed content. Confirmed hovers are recorded retroactively, immediately before the
  confirming action, flagged `inferred: true` on the payload (consumers replay them as optional
  steps). Nested menus emit one hover per level (candidate stack). Reveals caused by a committed
  action (click-to-open menus) are suppressed; candidates expire when their revealed content is
  removed or re-hidden. Reveal idioms covered (each verified on a real site):
  - nodes mounted into the DOM (React/portal menus, tooltips);
  - `hidden`/class/style flip on the hidden element itself (Bootstrap `.show`);
  - state-class flip on an always-visible ancestor whose CSS shows a hidden descendant
    (Beaver Builder `li.focus > ul.sub-menu`) — descendant scan, gated to the pointer's chain;
  - `opacity: 0` + `pointer-events: none` fade menus — visibility is opacity-aware (Playwright's
    own `isElementVisible` deliberately is not), and `transitionend`/`animationend` re-evaluates
    fades that are still at opacity ≈ 0 one frame after the triggering mutation;
  - pure-CSS `:hover` menus hidden by off-screen positioning (`.sub-menu { left: -9999px }`,
    a common WordPress theme idiom) — a full-size box entirely at negative document coordinates
    counts as invisible (unreachable by scrolling, unlike below-the-fold content), and since the
    reveal fires no mutation and no transition, a capped watch list of off-screen elements is
    polled on every pointer entry;
  - pure-CSS `:hover` display/visibility flips (Suckerfish `li:hover > ul { display: block }`)
    — a whole-document sweep for seeded-invisible-but-now-visible elements runs on each dwell.
  Remaining known gap (spec, *Known gap*): a sub-dwell (<300 ms) sweep through a mutation-free,
  non-off-screen pure-CSS menu — no signal fires before the pointer moves on.
  Hardening from production debugging (all covered by tests):
  - invisibility seeding re-runs at window `load` (reconciling), on the first pointer move
    (additive), and whenever a stylesheet arrives late (link `load`, `media` attribute flip, or
    an injected `<style>` — additive) — async CSS (WP Rocket) can hide menus after every earlier
    seed point on a cold cache, with no DOM mutation on the menu itself;
  - a class flip on a visible element re-seeds its subtree: closing a menu by removing the state
    class from the `<li>` re-hides the panel purely via CSS (the panel never mutates and
    `animation: none` fires no transition), and without re-registering it every reveal after the
    first would be undetectable once a committed action flushed the candidates (JetMenu);
  - zero-size containers with visible overflow (Elementor headers compute 1440×0) are not
    seeding boundaries — only clipping zero-size containers hide their subtree;
  - `display: contents` wrappers (Tailwind `.contents`) are not seeding boundaries
    either — `checkVisibility()` calls them hidden (no box) while their children
    render, which would turn every such wrapper into a false reveal that any later click
    inside it confirms;
  - candidates expire only when revealed content leaves the DOM, never on re-hiding — animated
    menus (JetMenu) dip through hidden states mid-interaction, and clickability at confirm time
    already proves the reveal mattered;
  - a revealed root that leaves the DOM falls back to its mount parent (body-level parents
    excepted) — AJAX menus render in stages (empty panel → loader → rendered Elementor
    template, each tick replacing the last), and losing the only root between ticks must not
    cost the trigger candidate (JetMenu template loading, systematic on fast first hovers);
  - the recorder's own overlay elements (`x-pw-*`) are excluded from seeding, reveals and
    attribution — the glass pane mounts around user interactions and, being permanently
    connected, a candidate holding it as a revealed root would never expire;
  - `<body>`/`<html>` never anchor dwell or reveal attribution — the pointer regularly parks
    on dead space while waiting for slow menu content (and headed browsers interleave stray
    OS-cursor events), and a recorded body hover replays as a no-op;
  - the engine's pointer feed listens on window for `mousemove` + `pointermove` +
    `pointerrawupdate`, not only through the recorder's document-level dispatch — consent
    blockers (CookieYes) capture window mousemove pre-consent, stopImmediatePropagation it and
    re-dispatch untrusted copies: page menus still open while the engine would see no trusted
    move at all (the recorder injects after page scripts, so it always loses the capture
    registration order; redundant event types make the order irrelevant).
  Diagnostics: per-frame main-world global `__pw_recorderHoverDebug()` (candidates, revealed
  roots, entered chain) — the intended way to debug a missing hover step on a live page.
  Full design and rationale: zazu's `docs/specs/hover-step-recording.md`.
  File map:
  - `packages/injected/src/recorder/hoverInference.ts` — the engine (new file; state, signals,
    confirmation, performance batching).
  - `packages/injected/src/recorder/recorder.ts` — `JsonRecordActionTool` integration: pointer/scroll
    feed, `_recordConfirmedAction` (emits confirmed hovers before each recorded action).
  - `packages/injected/src/recorder/pollingRecorder.ts` — main-world global
    `__pw_recorderHoverDebug()` (same pattern as `__pw_refreshOverlay`). A pre-assert flush global
    (`__pw_recorderFlushInferredHovers()`, called by the embedder before assertions, which bypass
    the recorder) lived here until 2026-09-15: an assertion has no target to test containment
    against, so the flush recorded every candidate with a still-visible reveal — junk hovers ahead
    of each assertion. Only committed actions confirm hovers now.
  - `packages/recorder/src/actions.d.ts` — `HoverAction.inferred?: boolean`.
  - `packages/playwright-core/src/client/browserContext.ts` — `_simplifyRecordedAction` forwards
    `inferred` onto the `recorderaction` payload.
  - `docs/src/api/class-recorderactionpayload.md` — payload docs (regenerates `types.d.ts`).
  - `tests/library/inspector/hover-inference.spec.ts` — regression tests, one local fixture per
    reveal idiom above; run with
    `npx playwright test --config=tests/library/playwright.config.ts --project="chromium-*" hover-inference`.
    Run these after every rebase — an upstream recorder change that silently breaks the engine
    shows up here first.

- **`Locator.generateSelectors()`** — public on-demand selector generation for the element a
  locator strictly resolves to (consumer: zazu's relocate mode, see its
  `docs/specs/relocate-mode.md`). Returns the same scored `selectors` the recorder emits at
  capture time, plus `frameSelectors` for elements inside iframes (reuses the recorder's
  `generateFrameSelector` walk). Generation calls core
  `injectedScript.generateSelector` with record mode's exact options (`multiple: true`,
  `collectSelectors: true` — what `recordSelectors: true` hardwires — and the context's
  `testIdAttributeName`), so ranking and interactive-ancestor promotion match a fresh recording
  by construction; no recorder session is required. Plumbing follows the standard channel path:
  `packages/protocol/spec/frame.yml` → generated channels/validator/metainfo,
  `server/frames.ts` (`generateSelectors`), `server/dispatchers/frameDispatcher.ts`,
  `client/locator.ts`, `docs/src/api/class-locator.md` (regenerates `types.d.ts`). Guarded by
  the `generateSelectors` tests (capture parity, frame chain, promotion, strictness) in
  `tests/library/inspector/recorder-api.spec.ts`.

- **`point` on recorded actions** (`packages/injected/src/recorder/elementPoint.ts`, new file) — every
  locator-bearing action the api-mode recorder emits carries the document-space center of the
  recorded element in its own frame: bounding-box center plus the frame's scroll offset, read on
  the retargeted element in the same tick as its rect, at every `_recordConfirmedAction` site
  (`recorder/recorder.ts`) and on inferred hovers (`recorder/hoverInference.ts`, captured with the
  candidate's selectors). Absent for a box with no area. `positionRatio`'s sibling in every respect —
  same capture sites, forwarded by `_simplifyRecordedAction` (`client/browserContext.ts`), documented
  on `RecorderActionPayload.point` — but it says *which* element, not where on it: the consumer
  (zazu's run mode) hit-tests it when the selectors match several copies and none names one. Full
  design: zazu's `docs/specs/self-healing.md`. Guarded by the `point` tests in
  `tests/library/inspector/recorder-api.spec.ts` and one in `hover-inference.spec.ts`.

- **`fingerprint` and `collection` on recorded actions** (`packages/injected/src/fingerprint.ts`
  and `packages/injected/src/collection.ts`, new files, reached through
  `InjectedScript.describeElement`). Read beside `point`, on the same retargeted element and in the
  same tick, through `Recorder.elementFacts` (`recorder/recorder.ts`), which every capture site and
  the inferred hover's candidate (`recorder/hoverInference.ts`) now call; only a recorder collecting
  scored selectors (`recordSelectors`) reads them. The fingerprint is the element's role, accessible
  name, tag, visible text (never a field's value), a field's label, up to 3 context entries
  (meaningful ancestors innermost first, then the nearest visible heading before it) and `repeat
  { index, count }` when it is one of several structural copies: the first ancestor whose parent
  holds other children of its tag and role in which the path down to the element (tag and role per
  hop, open shadow roots crossed) also matches — at most 15 hops and 2000 node visits. `repeat.distinct`
  is `true` when none of the other copies' targets (the first 50) is called as the element is — its
  accessible name, else its own text — compared without case or spacing, two targets with neither
  being equal: a menu's entries, a list of
  differently named links. `repeat.text` is the copy's first visible text that up to 5 copies
  beside it do not show (a card's title, a row's first cell), absent when it shows nothing of its
  own. On a repeated
  element, the collection: `items`, selectors matching every copy and nothing outside their parent
  (role, a shared stable attribute, a shared non-generated class, scoped by the parent's best
  non-text selector when needed, `:scope > tag` as the floor), and `target`, the element's
  selectors generated with the copy as root and kept only when each names exactly one element in
  every copy (the child chain from the copy as the floor); absent when either list validates
  empty. Forwarded by `_simplifyRecordedAction`, documented on `RecorderActionPayload`; the same
  reads on demand through `Locator.generateSelectors({ fingerprint, collection })` (protocol field,
  `server/frames.ts`) for a consumer re-reading an
  element it already resolved. Guarded by the fingerprint, repeat and collection tests in
  `tests/library/inspector/recorder-api.spec.ts` and one in `hover-inference.spec.ts`.

- **`container` on recorded actions** (`packages/injected/src/recorder/popupContainer.ts`, new file,
  replacing `cookieBanner`) — the popup the recorded element sits in, read by `Recorder.elementFacts`
  beside `point`, so on every capture site and on the inferred hover's candidate: the nearest cookie
  banner root (the attribute `window.__pwCookieBannerAttribute` names), otherwise the nearest `dialog`
  or `alertdialog`, otherwise the outermost fixed-position ancestor (`overlay`), open shadow roots crossed; its scored
  selectors, and `prompted` when an ancestor is in the `WeakSet` the consumer's page script keeps in
  `window.__pwPromptedElements`. Forwarded by `_simplifyRecordedAction`, documented on
  `RecorderActionPayload`. See zazu's `docs/specs/interstitials.md`. Guarded by the container tests in
  `tests/library/inspector/recorder-api.spec.ts`.

- **A click on a `<label>` records once** (`packages/injected/src/recorder/recorder.ts`,
  `JsonRecordActionTool`). The browser follows a label click with a second click on the labelled
  control (the label's activation behavior): trusted, dispatched in the same task, and in
  Chromium and Firefox carrying the original `detail` and coordinates (WebKit zeroes `detail`), so
  nothing on the event tells it apart. Upstream records it as a second action. Replayed, it clicks
  the control again, where a floating label covering the input intercepts the pointer until the
  step times out. On a checkbox or radio it becomes a spurious `check`/`uncheck`. After recording
  a click whose composed path holds a label whose `control` is not on that path, the tool drops
  the next click if it targets that control and arrives before a zero-delay timer fires. The
  recorded label click re-creates the forwarded click natively on replay. This retires the fork's
  earlier `checkbox && detail === 0` drop. That rule only matched WebKit's forwarded click, and
  its one remaining effect was to lose keyboard toggles (Space, or arrow keys in a radio group,
  which are `detail === 0`): every click reaching a checkbox/radio now records `check`/`uncheck`.
  Full design: zazu's `docs/specs/label-click-recording.md`. Guarded by the label, checkbox and
  radio tests in `tests/library/inspector/recorder-api.spec.ts` (forwarding per control kind,
  implicit labels, floating label, hidden custom checkbox, radio group, and must-still-record
  cases: direct clicks, a later user click, a prevented label default, keyboard toggles).

- **Recorded selectors leave out classes the hover or the press added**
  (`packages/injected/src/recorder/recorder.ts`: `Recorder._onPointerOver`/`restClassesFor`,
  `JsonRecordActionTool._press`; `hoverInference.ts`; `isGestureClass` in `selectorCollector.ts`,
  read by its class candidates and by `cssFallback` in `selectorGenerator.ts`). The recorder
  generates a click's selectors on `click`, and an inferred hover's once the hover has revealed
  something. By then the page has often changed classes on the element: `is-highlighted` or
  `is-hovered` on `mouseenter`, a focus-ring suppressor or `is-pressed` on `mousedown`. Upstream
  reads them, so a class combination made unique by such a class becomes a locator that cannot
  match at replay, which resolves before the action moves the pointer there.

  `Recorder` listens to `pointerover` (capture, on the document: before the page's
  `mouseover`/`mouseenter` handlers) and keeps, for each element on the pointer's composed chain,
  the class list it had when the pointer entered it, dropping the elements the pointer left. At
  `pointerdown` (or `mousedown` without pointer events) the press takes those snapshots, and the
  current classes for the elements the pointer never entered. Inferred hovers take the snapshots
  alone. Both pass them to generation as `restClasses`, and both class readers skip, for those
  elements, every class missing from them. Elements outside the map are read as they are. After
  each recorded action, once the page's handlers have run, the snapshots of the chain under the
  pointer are refreshed: replay leaves the pointer there too, so that is the state the next
  step resolves in. A node the page created under the pointer in reaction to the hover
  (ngx-bootstrap's date picker rebuilds its rows, the hovered day already highlighted) inherits
  the snapshot of the node it replaced: same depth on the snapshotted chain, now disconnected,
  same tag. That lookup runs both on `pointerover` and when the press or a hover step reads the
  snapshots, since browsers differ on whether a fresh `pointerover` reaches the new node. Since
  2026-10-06 the snapshots also cover the descendants, three levels deep, of the control under the
  pointer (`iconSubtree`): the icon a nameless control is named by must be read at rest even when
  the pointer is on the control's padding and never entered it. Full design: zazu's `docs/specs/press-class-recording.md`. Guarded by the
  press and hover class tests in `tests/library/inspector/recorder-api.spec.ts` (press: target,
  structural fallback, ancestor anchor, classes kept at rest and when toggled during the press,
  snapshot per press; hover: target, ancestor anchor, re-rendered target, inferred hover step,
  classes kept from before the pointer arrived, snapshot per entry).

- **`recordSelectors: { capture: false }`** (`_initializeSelectorRecorder` in
  `client/browserContext.ts`; since 2026-10-21). Installs the recorder without capturing: it starts
  in mode `none` (no `mode` sent, so the page gets the idle tool and hover inference never
  installs) with `omitCallTracking`. Outside recording, the server would otherwise highlight the
  target of every call in the page, and that highlight's tooltip changes what text candidates
  match. `PollingRecorder` is injected whatever the mode, so `__pw_resolveAll` stays, and
  `locator.generateSelectors()` returns the same lists as with capture on. `capture` defaults to
  `true`. Consumer: zazu's run and relocate modes, which read nothing the capture tool produces.
  A replayed hover once blocked a page for 58 minutes in hover inference's ahead-of-time
  generation. Full design: zazu's `docs/specs/replay-without-capture.md`. Guarded by the three
  "capture off" tests in `tests/library/inspector/recorder-api.spec.ts`.

- **`BrowserContext.waitForRecordedActions()`** (`Recorder.waitForRecordedActions` and the
  `_recordQueue` in `server/recorder.ts`, the internal `waitForRecordedActions` protocol method;
  since 2026-10-22). Resolves once every action the page reported so far has been emitted as
  `recorderaction`. Upstream emits an action only after describing its frame, which for an iframe
  takes round trips into the parent, so an action can reach the client long after the call that
  caused it returned, and a later main-frame action could overtake it. The server now records
  actions one at a time, in the order the page reported them; the wait does one round trip into
  every frame (a frame's binding calls arrive before its answer), yields a turn so their handlers
  join the queue, and awaits the queue. Consumer: zazu's record prelude, which replays a block
  muted and must not unmute while a replayed action is still on its way, or it becomes a step
  the user never took (zazu's `docs/specs/block-steps.md`). Guarded by the four
  `waitForRecordedActions` tests in `tests/library/inspector/recorder-api.spec.ts`: the iframe
  one fails with the wait emptied or without its queue wait, the ordering one without the
  queue.

- **`window.__pw_resolveAll(selectors, stableMs, token)`** — main-world global installed by
  `PollingRecorder` in every frame (same pattern as `__pw_recorderHoverDebug`), so it
  exists wherever `recordSelectors` is on; consumer: zazu's run mode, see its
  `docs/specs/consensus-locator-resolution.md`. One synchronous resolution pass over a step's
  selectors through `injectedScript.querySelectorAll` — no `await` between them, so all N see
  the same DOM — returning, per selector, a per-pass ordinal naming the element it matched
  when it matched exactly one (equal ordinals = same node) and its match count; a selector
  that matches ≠ 1 element, or fails to parse, names nothing and never throws. Meant to be
  polled with `waitForFunction`: it returns null until at least one selector resolves uniquely
  and the agreement pattern — the partition of selector indices into same-node groups, not
  the nodes themselves, so a keyed re-render still settles — has held for `stableMs`, with
  the clock kept on `window.__zazuResolve` and keyed by the caller's token so a later step can
  never inherit an earlier one's stability; `stableMs` 0 returns the current pass
  unconditionally. Ranking is deliberately not here — everything tunable stays consumer-side.
  The pass also carries `ancestors` (since 2026-09-23): per uniquely-matched element, the ids of
  the other matched elements that contain it, so a consumer ranking disagreeing groups can tell a
  wrapper and the control inside it from two elements that genuinely disagree.
  Files: `packages/injected/src/recorder/resolveAll.ts` (new), the `__pw_resolveAll` line in
  `recorder/pollingRecorder.ts`. Guarded by the five `resolveAll` tests in
  `tests/library/inspector/recorder-api.spec.ts`.

- **Collected selectors** (`packages/injected/src/selectorCollector.ts`, new file) — an action
  carries a scored set of selectors, `{selector, score}[]` sorted strongest first, under
  `selectors`. Upstream's generator
  enumerates dozens of candidates and keeps exactly one per family, so an element deep in a
  repeated list came out with two selectors, both derived from its text: change the text and every
  locator on that step dies at once. Collection keeps what the enumeration already computed, then
  adds what it structurally cannot produce — a `cssFallback` structural path, stable-attribute CSS
  (`href` without query or fragment, `name`, `type`, `role`, `alt`, `title`, non-testid `data-*`),
  a unique class token, and chains (`anchor >> target`) that re-express a unique candidate through
  a different failure mode.

  **Nothing collected reaches selection.** Every candidate added here is kept out of the
  `combineScores` comparisons the generator uses to pick the primary, so the injected
  `generateSelector` still returns byte-for-byte the `selector` and `selectors` it always did —
  codegen, the inspector and the highlight are untouched. The ~100 upstream cases in
  `tests/library/selector-generator.spec.ts` are the guard: they pin the primary for that many
  DOM shapes and must stay green untouched.

  **The engine's names stop at the injected boundary.** Inside `selectorGenerator.ts` the scored
  set is `rankedSelectors`, sitting next to upstream's unscored `selectors`. Everything the fork
  exposes — `actions.ActionWithSelector`, the `recorderaction` payload,
  `Locator.generateSelectors()`, the protocol — carries the scored set as `selectors` and no
  unscored list at all, so one name means one thing from capture through to a consumer's storage.
  The payload also names no primary: `selectors[0]` is the strongest entry and picking it is the
  consumer's decision, while the engine's own pick (`action.selector`) stays internal, where
  codegen and role/text metadata still read it. Consequences of dropping the unscored list: the
  inspector's own tools (`RecordActionTool`, `InspectTool` — the path taken when
  `collectSelectors` is off) no longer attach any list to their actions, so `--target=json`
  codegen output no longer carries `selectors`; text expectations (`assertText`,
  `assertSnapshot`) carry an empty set, since the generator deliberately collects nothing for
  them.

  Each entry carries Playwright's own engine `score` (lower is stronger), not a new scale. That
  choice removes a tuning surface rather than adding one, and it comes with the arithmetic for
  free: `combineScores` sums `score_i × (len − i)`, so a chain always scores worse than both of
  its halves, with the anchor dominating — the "a chain is worth its weakest link" rule needs no
  implementation. The one number added is a depth term on structural paths
  (`kCSSFallbackScore + depth × 1000`), applied to the *emitted* score only, because every
  `cssFallback` path otherwise scores an identical `10⁷` and the family collection produces most
  of would be internally indistinguishable. Read the scale as ordinal: it orders families, it does
  not measure how much better one is than another, so turning a score into vote mass is the
  consumer's job (see zazu's consensus spec).

  What keeps the set from being one locator repeated: chains anchor only on ancestors that name a
  *scope* — never `body`/`html`, never an ancestor whose own best selector is positional (that
  re-states the structural path already emitted, one token longer) — at most two anchors per
  candidate walking nearest-first, at most two chains per anchor, one chain per
  (anchor element, target candidate) pair, and chains interleaved so each target candidate places
  its best before any places its second. Normalized and exact spellings of one fact
  (`[name="X"i]` vs `[name="X"s]`) collapse to one slot.

  Refused at the emission gate, even when it is the legacy selector: any candidate naming an
  element by a build-generated class (`sc-imWYAI`, `elementor-element-1f1818a`; since 2026-09-02)
  or by a per-render id (`#id323`, `#j_idt23`, `#ctl00_…`; since 2026-09-23) — recognised by shape,
  never by framework: a `-`/`_` segment of five or more characters with two or more digits
  interleaved with letters, plus upstream's own `isGuidLike`, which alone let a counter through
  once it was three digits long. Chains anchored on such a name go with it. A floor admits them
  after all when nothing else survives, so a set is never emptied. Ids skip the capitals rule
  classes have (it targets CSS-in-JS hashes and would hit `payment__PONumber`); digit-only
  segments stay for both (`input_4_27_6`, `col-md-6`).

  Frame hops get the same treatment: `generateFrameSelector` runs the collector on each iframe of
  the chain, so `frameSelectors` is `{selector, score}[][]` (one scored set per hop, outermost
  first) instead of `string[][]` — the same shape as `selectors`. Its 2s-race fallback (`iframe[name=…]`/`iframe[src=…]`)
  is scored last-resort, because the engine never inspected it.

  Budget: `recordSelectors: { max }` on the context (default 10), plumbed to
  `locator.generateSelectors({ maxSelectors })` and to each frame hop with the same default so a
  relocated step matches a fresh recording. Payload: `RecorderActionPayload.selectors`. Full design and rationale:
  zazu's `docs/specs/weighted-locator-generation.md`. Files: `selectorCollector.ts` (all policy),
  thin hooks in `selectorGenerator.ts`, `recorder/recorder.ts` (api-mode capture sites),
  `recorder/pollingRecorder.ts`, `recorder/src/actions.d.ts`, `client/browserContext.ts`,
  `client/locator.ts`, `client/types.ts`, `server/frames.ts`, `server/recorder.ts`,
  `server/dispatchers/frameDispatcher.ts`, `server/recorder/recorderUtils.ts` (frame hops),
  protocol `browserContext.yml`/`frame.yml`, and the two API docs. Guarded by the `collected selectors` block in
  `tests/library/selector-generator.spec.ts` plus three payload/API tests in
  `tests/library/inspector/recorder-api.spec.ts`.

- **A nameless control is named by its icon** (`addIconCandidates` in `selectorCollector.ts`, one
  hook in `selectorGenerator.ts`; since 2026-10-06). A control with no
  accessible name (or a name of icon-font glyphs only), no text, and own classes shared with other
  elements, such as a magnifier button `<button class="btn btn-primary"><i class="app-icon-search"></i></button>`,
  got only positional locators (`internal:role=button >> nth=5`, `button:nth-child(3)`). A step
  carrying nothing else decides on its first one, so a button added earlier in the page moved it
  onto another button: found on a production order search, which clicked the disabled "Appliquer
  les filtres" instead. Collection now reads the classes of the control's descendants, three
  levels deep, shallowest first, through the same filters as its other class readers (generated
  names, gesture classes), and keeps up to two unique `internal:role=<role> >> internal:has=".<class>"`
  candidates (the tag name when the control has no role). Score: role 510 + class 600, so 1620,
  inside zazu's deciding band and far from its gate. The search runs only when no other
  candidate under the floor (10⁴) resolves to the target: a control anything else decides is not
  named by its icon. It runs at most 8 queries, because each one checks the subtree of every
  element of the control's role or tag on the page's main thread. Since 2026-10-21, both checks
  happen before the first query. Before that, the gate was applied in `build`, after every query
  had run, and a replayed hover on a nameless table container blocked a production page for 58
  minutes. A shared icon (`.app-icon-close` on three buttons) yields nothing. Collect-only
  like every collected candidate: the primary selector is unchanged. Full design: zazu's
  `docs/specs/icon-only-control-recording.md`. Guarded by the six icon tests in the `collected
  selectors` block of `tests/library/selector-generator.spec.ts` (plus two that count the
  queries: none when another locator decides, eight at most otherwise) and the three icon tests in
  `tests/library/inspector/recorder-api.spec.ts` (click on the icon, beside it, hover class on the
  icon).

- **Covered-target substitution inside `click`** — one of the fork's changes to what `click` may
  click (see also the two label entries after this one). Some interactive tiles stack sibling anchors
  that all navigate to the same URL and reveal one above the others on hover. Clicking requires
  moving the mouse onto the element, which is what reveals the cover, so the click creates its
  own interceptor: every retry re-hovers and the hit-target check fails again. A real user never
  clicks the underlay — their click lands on the cover, whose anchor declares the same
  destination — and that is what this reproduces. Full rationale: zazu's
  `docs/specs/covered-target-click-fallback.md`.

  **It never shortens a failure.** The caller's timeout stays the only thing that ends the retry
  loop, with the error it always produced. When the substitution declines, `_retryAction` simply
  continues. A refusal costs nothing and looks like nothing.

  *Knowing the target is unreachable.* No new hit test was needed: the action already runs two,
  and they were merely indistinguishable to the caller. `setupHitTargetInterceptor` checks the
  point *before* the interceptor is armed and the pointer has moved; the interceptor's listener
  checks again on the first real event. Preliminary passing and event-time failing means the
  cover materialised as the pointer arrived, so retrying cannot converge — carried as
  `revealedUnderPointer` on the existing `{ hitTargetDescription }` result. Both paths also
  carry the point it happened at, in viewport and frame coordinates, so the substitution works
  from what the failed attempt resolved instead of re-deriving it. The flag is withheld when the
  preliminary check was skipped: a transformed iframe has no translatable hit point, so an
  event-time interception there says nothing about when the cover appeared.

  *When it may fire.* Proof is necessary but not sufficient — substituting must never pre-empt a
  click that was about to work. `_retryAction` waits for one attempt per scroll alignment (the
  alignments are cycled precisely because a sticky overlay often *is* escapable by scrolling
  differently), which also costs the loop's own `0+20+100+100ms` of waiting, so a cover that
  clears on its own is waited out rather than substituted for. Any attempt not ending in an
  interception resets the count, and so does a locator handler running: `addLocatorHandler`
  exists to dismiss exactly these overlays, so a handler firing is the page being actively
  changed between attempts — the opposite of the futility the proof claims.
  `performActionPreChecks` and `_performLocatorHandlersCheckpoint` (`server/page.ts`) return
  whether a handler ran, for that reason alone. Offered at most once per action call, re-armed
  when those counters reset, and only for plain left single clicks (no modifiers, no
  multi-click, no `force`, no `trial`) — anything else means something a cover cannot be assumed
  to do the same way. No other action offers a recovery.

  *Guards*, all required: the target is (or is inside) a link whose `href` leads somewhere — a
  bare `#` and `javascript:` are the "anchor as button" idioms and prove nothing; something
  other than the target is on top at the point; the element on top is inside a link resolving to
  the identical absolute URL; both links carry the same `target` attribute. Interception from an
  ancestor document never arrives here at all — the frame check catches it before the
  interceptor is armed, so it is never flagged as pointer-revealed.

  The design point is that the guards read the hit chain the browser itself hit-tests. Rather
  than rebuild an approximation from outside the page — `document.elementFromPoint` plus
  `closest('a')` — `expectHitTarget` was split so its chain is reusable: it descends into the
  target's own shadow roots (so "nothing intercepts" stays correct for a target inside one),
  carries the `display: contents` and cross-browser element-ordering workarounds, and walks
  `assignedSlot ?? parentElementOrShadowHost` — the composed tree a click is dispatched along,
  which for slotted content reaches an anchor `closest()` cannot see. Targets are retargeted
  with the same `'button-link'` behavior `setupHitTargetInterceptor` uses, so this and the check
  that just failed agree on which element they mean. Nothing is re-derived between deciding and
  clicking, so there is no window for the page to move in between.

  Known limits, each pinned by a test: a cover already present when the click starts is never
  proven unreachable and is refused even when it leads to the same place; likewise a cover
  revealed by an *earlier* action with the pointer still parked on the element, since the
  evidence is a transition; and an interceptor whose anchor lives inside a *closed* shadow root
  is opaque to everything outside it, this chain included.

  Deliberately silent: `click` returns void and records the substitution only in its call log,
  so a caller cannot tell a substituted click from a plain one. Giving `click` a return value
  would change the signature of the most-used method in the API for one consumer. If that ever
  needs fixing, a page event is the additive way.

  Files: `packages/injected/src/coveredTarget.ts` (the guards, kept out of upstream files),
  `packages/injected/src/injectedScript.ts` (`hitTargetChain` extracted from `expectHitTarget`,
  which is otherwise unchanged, plus a thin `coveredTargetHref`), `server/dom.ts`
  (`PerformActionResult`, `scrollAlignments` hoisted to module scope so `_retryAction` can count
  against its length, `_performPointerAction`, `_retryAction`'s counters and recovery hook,
  `_click`'s eligibility gate, `_clickCoveredTarget`), `server/page.ts` (the two pre-check
  functions returning a boolean). No protocol, client, type or docs change: this is not new API,
  and no upstream test file is modified. Guarded by
  `tests/page/click-covered-target.spec.ts`; run with
  `npx playwright test --config=tests/library/playwright.config.ts --project="chromium-*" click-covered-target`.
  Its refusal and restraint cases are the regression tests — this makes `click` hit an element
  other than the one asked for, so every guard preventing it from doing so wrongly is pinned
  there, refusals assert an empty click log *and* a failure on the caller's timeout, and every
  fixture is hover-revealed because a cover present at rest would refuse without the guards
  being consulted at all.

- **A click on a hidden checkbox or radio goes to its label** (`server/dom.ts`, `_click`, since
  2026-06-11). Custom checkboxes hide the real input (`opacity: 0`, zero size, `visibility:
  hidden` or `display: none`) and let the user click its label, which the browser forwards to the
  input. When a click targets such an input, has a label, and that label holds no interactive
  descendant (links, buttons, form fields, `[onclick]`) that would take the click, `_click` acts
  on the label instead. Upstream fails on the hidden input until its timeout.

- **A click on an empty label lands where its control is drawn** (`server/dom.ts`, `_retryAction`
  and `_click`, `_clickEmptyLabel`; guards in `packages/injected/src/emptyLabel.ts`, exposed as
  `emptyLabelControl`/`emptyLabelHit` in `injectedScript.ts`). Some switches are drawn entirely
  by CSS on an empty label (Bootstrap's custom-switch: `::before` is the track, `::after` the
  knob, the real checkbox under it at `opacity: 0`). Pseudo-elements give the label no box, so it
  is "not visible", and the redirect above sends a click on the checkbox to that same label:
  nothing of the control can be clicked, where a user's click lands on the drawn switch. Full
  design: zazu's `docs/specs/empty-label-click-fallback.md`.

  Same discipline as the covered-target substitution, and disjoint from it. `_retryAction`
  counts consecutive "not visible" attempts, in both forms the loop produces (the element-state
  check's `{ missingState: 'visible' }` and the click point's `error:notvisible`). Any other
  result or a locator handler running resets the count. Once it passes `scrollAlignments.length`
  (about 220 ms), the recovery is offered once, for plain left single clicks only. Guards, all
  required: the target is a `<label>` with an empty box, visible with its subtree
  (`checkVisibility`) and not inside a link or a button (a link is the covered-target fallback's
  case); it has a `control` that is not disabled; the control has a box; the browser's hit chain
  at the control's center (`hitTargetChain`, after `_checkFrameIsHitTarget`'s frame translation)
  is the label or the control. Then a real mouse click there, trusted events, and the browser's
  own label activation does the rest. Never a synthetic `dispatchEvent`. A refusal leaves the
  loop and its final error unchanged.

  Guarded by `tests/page/click-empty-label.spec.ts` (switch, toggling back, through the redirect,
  radio; refusals: covered switch, control without a box, disabled control, non-plain clicks,
  label inside a link; restraint: a label getting its box while waiting is clicked normally; and
  one page carrying both this fallback and a covered target, each clicked through its own path).

- **A click that no pointer event reached is retried, then fails with that reason**
  (`server/dom.ts`, `_retryAction`, `_performPointerAction`, `_click`, `_settlePointer`;
  `injectedScript.ts`, `setupHitTargetInterceptor` and `watchSubtree`; since 2026-11-03).
  Upstream's hit-target interceptor judges a click by the first pointer event it sees, and when
  it sees none it reports the click as done. Some pages rewrite the element under a freshly
  arrived pointer (a store's product cards uncomment a hidden slide on `mouseenter` by
  rewriting their `innerHTML`, and each rewrite is a new arrival, so it chains). The browser
  then holds a detached node as the one under the mouse, the press goes there, and nothing
  reaches the document: upstream's click "succeeds" and the page never moves. Same in upstream
  1.60.0. Full design: zazu's `docs/specs/undelivered-click-fallback.md`.

  For a plain left single click only (the gate of the two fallbacks above),
  `setupHitTargetInterceptor` is asked to report the absence of events: `stop()` returns
  `'error:undelivered'` when no event reached its listener and no concurrent action displaced
  that listener (a displaced one hears nothing whether the events came or not; upstream's
  parallel-clicks test caught this). Every other caller keeps `result || 'done'`. A click
  whose navigation tears the context down before `stop()` is read stays done, as before.
  `_retryAction` then runs every later attempt settled: before the press, `_settlePointer`
  moves onto the point, waits until the target's subtree has gone 100 ms without a mutation,
  and moves again while a move still changes it, capped at 1 s; the click's own move then
  makes the browser hit-test what is there now. A pause alone does not do it: without a fresh
  move the browser keeps the detached node. If the press still never arrives, the click fails
  on its timeout with `click not delivered: no pointer event reached the page` in the call log.
  Known limit: a page whose own `window` capture listener, registered before Playwright's,
  stops every one of the eight interceptor events now fails with that reason where upstream
  passes.

  Guarded by `tests/page/click-undelivered.spec.ts` (the fixture losing a press made on arrival,
  in Chromium; the rewritten card clicked exactly once; an ordinary link; a link that
  navigates at once; the failure with its reason; non-plain, trial and force clicks unchanged).

- **`check` and `uncheck` wait for the state the page sets after the click** (`server/dom.ts`,
  `_setChecked`; since 2026-11-06). Upstream reads the checked state once, right after the click,
  and throws `Clicking the checkbox did not change its state` if it has not moved yet. A
  framework that owns the checkbox cancels the native toggle and sets `checked` from its model a
  moment later (PrimeNG's multiselect options in Angular: in a production test, the option was
  selected and the box checked about 40 ms after the throw). So the state is read again every
  50 ms, for up to 1 s, inside the action's own timeout. The click is never repeated, since a
  second click would toggle the box back. A box that never changes still throws the same error,
  1 s later.

  A page that first saves the choice to its server (a React storefront: the box is disabled
  while the request runs, and checked about 1.5 s after the click) outlasts that second. A
  disabled box is busy, so while it stays disabled the second starts over, and the action's
  timeout is the only bound. Full design: zazu's `docs/specs/checkbox-settled-state.md`.

  Guarded by `tests/page/page-check.spec.ts`:
  - a box whose page sets its state 100 ms after the click, checked and unchecked with one
    click each;
  - a box disabled for 1.5 s, then checked, with one click;
  - a box that never changes, and one that comes back from its busy period unchanged: both
    still throw, after one click.

- **No click position when the press was outside the recorded element** (`recorder.ts`,
  `_clickRatio`; since 2026-11-06). `positionRatio` is where on the recorded element the click
  landed, as a fraction of its padding box. A page can move the element between the press and
  the click: a field losing focus on the press re-renders the form. The recorder then measures
  a box that no longer holds the press point. It used to clamp each axis to [0, 1], so the
  replayed click aimed at the element's edge, where another element took it. It now records no
  ratio, as for a keyboard click, and replay clicks the center. Full design: zazu's
  `docs/specs/click-position-edge.md`. Guarded by the moved-element test in
  `tests/library/inspector/recorder-api.spec.ts`.

- **The aria snapshot masks the value of masked fields** (`packages/injected/src/ariaSnapshot.ts`,
  `isMaskedField`; since 2026-10-19). Upstream writes every input's value into the snapshot,
  passwords included: `textbox "Password": S3cr3t!`. zazu sends the snapshot to the model beside
  the screenshots and keeps it in its debug artifacts, which feed a benchmark, while the
  screenshots show the same field as dots. Rule: the snapshot never shows more than the page does.
  A `type=password` input, or a field masked by CSS `-webkit-text-security` (a CVV or a PIN), is
  written `••••` when filled, always four dots so the length does not leak, and with no value when
  empty. The value is masked, not dropped, so a filled field still reads as filled. A card number
  in a plain field is not masked: the page shows it. Full design: zazu's
  `docs/specs/visual-assertion-v2.md` (*Page text*). Guarded by the masked-field test in
  `tests/page/page-aria-snapshot.spec.ts`.

## Installation

Follow [CONTRIBUTING.md](./CONTRIBUTING.md) guidelines.

## Build locally

Do these following commands into `packages/playwright` to build `.tgz` file.

```Bash
npm install
npm run build
npm pack
```

Integrate it into a real project through `npm`:

```Bash
npm install produced-file.tgz
```

And look like this in `package.json`:

```JSON
  "dependencies": {
    "playwright": "file:./playwright.tgz",
  }
```
