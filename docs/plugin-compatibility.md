# Plugin compatibility and failure isolation

Status: proposal. The React 17 subscription fix is implemented separately in Metadata Translator v0.3.1. The capability registry and failure boundaries below are not implemented yet.

## Support policy

Use Stash v0.31.1 and v0.32.0 as the supported validation targets. A support statement requires the complete browser suite for both plugins and the isolated Metadata Translator backend integration suite on each target. Default themes and Linux amd64 are the runtime test environment; custom themes and other platforms need separate verification. Linux arm64 binaries are built but are not hardware-tested by the amd64 integration suite.

Other releases are unverified, not implicitly supported by a minimum-version comparison. On v0.29.3 and v0.30.1, `SceneList` and `FilteredSceneList` are not patch points, so JAV list/wall enhancements and translation batch actions cannot mount. The backend protocol can work while these UI features do not.

Keep routine CI lightweight: the existing four smoke tests include the React 17 subscription fallback. Full validation of the supported host versions belongs to explicit compatibility/release checks, not every push.

## Validation record

Validated on 2026-12-09 using the working-tree React 17 fix for Metadata Translator v0.3.1 and JAV Enhancer v0.1.0. Every target used a separate disposable Stash instance and synthetic library/model data; the real media instance was not changed during these checks.

| Stash | Complete browser suite | Real-Stash backend integration |
| --- | --- | --- |
| v0.31.1 | 105 passed: 17 JAV/card-detail cases and 88 Translator cases | Passed |
| v0.32.0 | 105 passed: 17 JAV/card-detail cases and 88 Translator cases | Passed |

Backend integration covers authenticated source reads, native queue/WebSocket progress, provider requests, cached results, unchanged originals, restart persistence and interrupted-request recovery. Browser coverage includes both plugin loading orders, native controls, mobile layouts, settings/model/parameter editors, cache management and task presentation. These are the existing automated scenarios, not a guarantee for arbitrary themes or third-party plugin combinations.

The first v0.31.1 run exposed a test locator that matched both connection feedback and a loading spinner. The locator was narrowed to the live feedback region, followed by a successful complete v0.31.1 rerun and ten affected connection/model cases on v0.32.0. No retries were added and no product assertions were removed.

### Metadata Translator v0.4.0 follow-up

The v0.4.0 working tree passed the complete 110-case browser suite on both v0.31.1 and v0.32.0. After final recovery changes, six focused cases passed on each target, including the new mobile dialog and persistent recovery-pause message. The routine four-test smoke selection remains unchanged.

Real-Stash integration passed on both targets with confirmed whole-library incremental translation, cache/active-work reuse, preview cancellation, restart persistence and interruption recovery. Fault injection confirmed that Raw Plugin errors can still finish the native job; a surviving matching worker lease is therefore reconciled independently of the native success label. Backend regressions cover a 10,001-scene checkpointed scope, schema upgrades, cancellation ownership, persisted three-attempt recovery limits and manual reset. All provider traffic in these checks used synthetic metadata and local mock services.

### Metadata Translator v0.4.1 model results

Both v0.31.1 and v0.32.0 passed the existing four browser smoke cases and isolated backend integration with the explicit model result protocol. Integration additionally verifies a model-preserved English series name succeeds for a Chinese target, creates an unchanged cache marker and is not sent again by a later incremental submission. Provider tests cover all three results, original-text fidelity, model-only preservation decisions, partial retries, malformed/legacy output and refusals. This backend change did not rerun the complete browser matrix; the v0.4.0 full-suite record above remains the UI baseline. No real-library provider requests were made.

## Capability checks

Each plugin owns its own small `compatibility.js` module and feature registry. Neither plugin depends on the other's runtime or global namespace. Keep feature state in memory for the page session; do not change Stash settings, translation storage or plugin enablement automatically.

Feature states are pending, available, unavailable and failed. Record a reason code, plugin/host/React versions when available, and a diagnostic summary. Unavailable means a required capability is known to be missing; failed means an installed enhancement encountered an exception. A feature that has not been visited or loaded remains pending.

Use host-provided libraries only; do not bundle another React instance or replace host React exports. Check core React hooks and patch functions before registering anything. Prefer native `useSyncExternalStore` when present and the existing layout-effect subscription fallback otherwise. Check router, Intl, Bootstrap, Apollo, icon and portal dependencies only for features that need them. A missing optional library must not prevent unrelated features from registering. Empty or invalid scene metadata is ordinary per-item input and falls back locally; it must not be classified as a host capability failure.

Do not treat every missing `PluginApi.components` entry as an unsupported host. Stash loads components lazily, and `PatchFunction` patch points are not automatically registered there. Inspect exported components at the relevant view after native loading; check expected props and returned element shapes inside our callbacks. Known host profiles document the extension points verified on each supported version. Registering an unknown patch name is not proof of support. A callback that has not executed stays pending rather than being reported as a failure.

No capability probe may submit a translation, test a provider connection, scan media or write configuration. Backend protocol/platform faults disable backend-dependent actions with an explanation. Provider authentication errors, timeouts and rate limits remain ordinary operation failures under the existing retry policy, not permanent capability failures. If native job subscriptions are unavailable, stop the event bridge and retain reads on view entry/focus; do not silently introduce polling.

| Feature | Dependencies to check | Fallback |
| --- | --- | --- |
| JAV grid | SceneCard image/details hooks and expected scene/date nodes | Native cover, title/date and selection controls |
| JAV list | SceneList adapter and native cell renderer | Native table cells |
| JAV wall | SceneList adapter, wall renderer and footer/link shape | Native wall footer |
| JAV details | ScenePage header shape | Native header |
| Translation display | Store subscription, scene fields and display nodes | Original metadata |
| Translation actions | Native toolbar/menu or list-operation shape, backend availability | Omit only the translation action |
| Translation manager | PluginSettings, native settings controls and required UI libraries | Local unavailable message in the plugin region |
| Queue presentation | Expected native queue rows and portal support | Original native description, controls and progress |

## Failure boundaries

1. **Registration and synchronous adapters.** Guard each feature independently. Catch only our adapter/registration work and return the incoming native result unchanged on failure. Do not catch and relabel exceptions from Stash or another plugin's original render. Stash exposes no patch-unregistration API, so registered callbacks must become no-ops when a feature is disabled; partial registration cannot be rolled back by pretending to unregister it.
2. **React rendering.** Put class-based error boundaries around plugin-owned UI islands: overlay text, table cells, wall footers, detail text/actions, navbar items, manager content and queue portal content. Boundaries use a minimal fallback that does not require the library or context that failed. Keep original native elements or their original text as the fallback for replaced display regions; added controls fall back to nothing. Preserve earlier plugins' incoming changes and test both plugin loading orders.
3. **Hooks and native media.** Move plugin hooks out of native before/after callbacks into stable plugin components. Catching a failed hook callback and conditionally skipping it on the next render can violate hook ordering. Do not put the entire card, scene page or media player under a plugin boundary: a fallback could otherwise unmount previews or interrupt playback. Keep native media, links and selection controls outside the plugin-owned islands.
4. **Asynchronous work and cleanup.** React boundaries do not catch event handlers, rejected promises, timers or observer callbacks. Guard those separately, isolate event-bus listeners, and dispose only resources owned by the failed feature. Stop its requests/retries where applicable, disconnect observers, unsubscribe listeners, remove portal hosts and restore owned classes/hidden labels. In particular, a failed code overlay must not leave the native checkbox hidden by a selection class. Other features and active backend work continue.

After a structural failure, disable that feature for the page session and show feedback once. Do not retry on every card render or persist an automatic plugin-disable setting. Page refresh rechecks capabilities; an explicit retry may be added to an existing manager message if necessary. Normal provider-operation errors continue to use their contextual feedback and existing retries.

## Diagnostics

Use a concise native notification once per failed feature/session when the host provides a usable notification context. Keep a persistent summary in Metadata Translator's existing management area; do not add a new settings page. Console diagnostics include the plugin/version, feature ID, locally authored reason and sanitized stack frames, but no credentials, provider payloads, original metadata or translations. Do not blindly log thrown Error objects: their messages or URLs can contain user values. If notifications themselves are unavailable, use the minimal local message or console without throwing another exception.

These measures isolate our runtime enhancements. They do not claim to recover arbitrary Stash/third-party failures, JavaScript syntax errors before code executes, or a broken native provider tree. Syntax/package checks remain required.

## Acceptance checks

- The complete baseline suites pass on v0.31.1 and v0.32.0 with both plugin loading orders.
- Removing an optional capability disables only the dependent feature; lazy components are not falsely reported as missing.
- Injecting an overlay/cell/footer/action failure leaves native navigation, checkboxes and media usable, with stable preview/player nodes.
- A queue failure restores the original label and leaves native stop, status, error and progress controls intact.
- A failed event subscriber does not prevent other listeners from receiving events; cleanup leaves no observer or retry loop behind.
- Native fallback and registration failures preserve valid React hook ordering across rerenders and navigation.
- Notifications are deduplicated and diagnostics omit media and credentials.

Keep pure capability/state/cleanup checks in unit tests. Add a small targeted browser failure-injection suite for boundaries and media preservation; do not expand the routine smoke suite into another full regression matrix.
