# Plugin frontend guide

This guide supplements [the root instructions](../AGENTS.md). Read [adopted design decisions](../docs/design-decisions.md) and the affected plugin README before changing presentation or interactions.

## Structure and boundaries

- Stash loads the manifest's scripts/styles directly and in order. Load shared helpers and feature factories before the registration entry point. Retain IIFE/namespaced browser exports and existing CommonJS exports used by Node tests.
- Registration must be idempotent. Keep stable adapters/components so navigation, repeated loads, selection or translation refreshes do not remount native players and previews.
- Keep plugins independent. Neither plugin is required to render the other; exercise both loading orders for shared scene-detail adaptations. Do not add another React runtime or copy Stash components into the repository.
- Use Stash-provided React, Router, Intl, Bootstrap, icons and hooks. Inspect the actual patch props/return tree on the host version before adapting them. Do not mutate Apollo records, original scene objects, editing inputs or native selection state to implement display changes.

## Module ownership

| Area | Files |
| --- | --- |
| WhisperJAV Headless Companion | `whisperjav-headless-companion/core.js`, `settings.js`, `tasks.js`, `batch.js`, `cards.js`, `reader.js`, `scene.js`, registration in `whisperjav-headless-companion.js` |
| JAV normalization/render adapters | `jav-enhancer/shared.js`, `shared.css` |
| JAV grid/list/wall | `jav-enhancer/cards/<layout>.js`, matching CSS |
| JAV scene headings, browser titles / registration | `jav-enhancer/scene-details.*`, `document-title.js`, `settings.js`, `jav-enhancer.js` |
| Translator registration and RPC | `metadata-translator/metadata-translator.js` |
| Translator locale/hash/store subscription | `locale.js`, `store.js`, `revision.js` |
| Translator read-only display adapters | `presentation.js`, `tags.js`, `tag-filters.js` |
| Translator native job events, synchronization/recovery | `events.js`, `sync.js`, `recovery.js` |
| Translator native queue rows | `queue-presentation.js` |
| Translator actions/settings/manager | `controls.js` |
| Translator focused dialogs/editors | `management-dialogs.js`, `library-actions.js`, `model-settings.js`, `request-parameters.js`, `parameter-settings.js` |
| Moji Companion core/settings/navigation | `moji-companion/locale.js`, `client.js`, `revision.js`, `store.js`, `settings.js`, `navigation.js` |
| Moji Companion performer views & entry | `moji-companion/performer-card.js`, `performer-details.js`, `moji-companion.js`, `moji-companion.css` |

Keep new feature logic in the responsible module. Extract shared helpers when there is actual shared behavior; do not grow registration files into product implementations or add a generic framework for one feature.

## Compatibility and native behavior

- v0.31.1 hosts React 17; v0.32.0 hosts React 18. Use `revision.js` for Translator subscriptions rather than directly assuming `useSyncExternalStore` exists. Never mutate host React exports.
- Do not infer patch support solely from `PluginApi.components`: native components load lazily and patch points need not appear there. Registering a patch name does not prove its callback executes.
- Preserve incoming native/other-plugin elements, links, focus, keyboard/touch/Shift selection and mounted media nodes. Constrain CSS to plugin-owned classes/regions; inherit theme colors and native typography where possible.
- Native DOM observation/portals are an existing narrow exception for queue rows in `queue-presentation.js`, where no direct patch point exists. Keep original descriptions/tokens and native stop/status/progress controls, and restore owned DOM/classes on cleanup. Filter pickers also lack a row patch point. Scope their observers to the sidebar and filter dialog, and preserve native labels and click handlers. Do not generalize this into settings-page DOM injection.
- Capability registries and broad per-feature error boundaries in [the compatibility document](../docs/plugin-compatibility.md) remain proposals. Do not claim they already exist or implement that separate architecture incidentally.

## Product behavior to preserve

WhisperJAV Headless Companion restores its built-in service on UI activity and scene creation. Keep recovery triggers lightweight and coalesced. Task views read local snapshots. The built-in service owns SSE, fallback polling and delivery. Preserve manual stops, the native synchronization task identity and the separation between work history and subtitle sources.

JAV Enhancer is read-only and activates on a non-empty native `code`; it does not scrape, infer a code from a filename or require StashBox membership. Keep its selection/hover/rating-ribbon behavior as documented in [its README](jav-enhancer/README.md), including the same cards on the home page. Grid and wall performer lists use English commas, one-line truncation and links; do not reintroduce the wall's old two-name/`+N` restriction.

Translator display is an overlay/cache view, never a metadata rewrite. Keep existing valid displayed text while a replacement is pending, show original text in Original mode and keep editing forms original. Current display scope is grid/home cards and scene details; JAV list/wall support does not establish Translator localization in those views. The scene's Translate button forces a refresh of selected fields but shares active work; pending status comes from persisted scene work, not only the last local click. Keep the base translation icon with a small queued/running indicator and disable duplicate submission. Its More menu offers translation deletion; the separate Retranslate and task-jump entries were removed deliberately.

Missing-field on-demand submission is independent of the display toggle and historical failures. Keep per-view deduplication and stale-response guards; re-entering a view may submit still-missing fields again. A cache deletion suppresses immediate regeneration for that view. Prefer existing native job events and serialized event/visibility reads to status polling; clean up subscriptions, observers, listeners, timers and abandoned responses.

## Native UI, text and feedback

- Use native settings groups, controls, tables, tabs, dropdowns, menus, dialogs and Toast hooks. Chinese user conversation is not permission to leave new repository docs/comments in Chinese; plugin UI text is bilingual and follows Intl locale.
- Keep management tabs centered and compact. Avoid empty feedback padding, tab-switch layout jumps and settings content growing without bounds. Put list-level completion/cleanup actions beside pagination. Long hints must wrap without displacing their action buttons.
- Show purpose and actionable state, not cache/generation/worker terminology, in normal product flows. Keep explanations of implementation in developer documents. Long settings values need summaries and an editor, not full inline dumps.
- Match native field terminology: **Details / 简介**, with backend field `details`. Do not restore a parallel Description/描述 name or leave mismatched UI/help/test aliases behind.
- The target-language selector combines Follow interface language with the native language options; do not restore separate follow/fixed switches. Translation fields are settings checkboxes, not scene-list toolbar controls. Show selection-specific actions only in selection mode.
- Keep model entry usable manually; model discovery is optional and uses native selects. Local filtering/search was deliberately removed. API key display says Configured/Not configured, never the key. Translator credentials are owned by its backend.
- Use native success Toasts for completed one-off actions and native error Toasts for request-parameter confirmation errors. Keep fixable dialog errors in the dialog and operation/list errors near their context; do not turn every background failure into a global Toast.
- Preserve bounded feedback lifetimes and cleanup on tab switches/unmount. Use native success and error Toasts for connection tests. Keep the busy indicator on the button.

The additional-request-parameter editor has one root object, recursive object/array items and one table header. Its read-only numbered JSON view must reflect every intermediate draft exactly, including invalid/empty keys and values, with live diagnostics. Keep inline values, native typed selects, icons, cell borders, fixed delete-left/add-right action slots, viewport-bounded internal scrolling and confirmation before discarding edits. Do not serialize through a representation that loses large integer literals or hides invalid draft content.

## Verification

Use Node tests for pure helpers/store behavior and focused browser cases for visible interactions. Include navigation/repeated loading, long or missing metadata, mobile widths, both plugin loading orders and relevant selection/preview behavior. UI behavior needs a browser check, not only successful syntax validation. Use synthetic data and the pinned Playwright image; never point browser tests at the user's real instance. Keep the four-case routine smoke selection small and put broad compatibility scenarios in explicit full/targeted runs.

Scene-heading adapters must preserve native components in public React children. Do not recognize another plugin's classes or introduce shared markers for composition. Browser-tab adapters use native title content/templates and committed title owners; retain route keys and layout cleanup across React 18 Suspense transitions. Keep tests for standalone activation, both loading orders, cache fallback, locale/site suffixes and navigation. Do not write or observe `document.title` to coordinate adapters.
