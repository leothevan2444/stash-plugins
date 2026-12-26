# Changelog

## 0.7.1

- Show tag translations in filter candidates, included and excluded selections, and applied criteria. Keep native search and saved filter values unchanged.
- Hide the informational hook summary while retaining both automatic translation switches.

## 0.7.0

- Translate shared tag names by default and optional descriptions in scene links, tag grids, tables and detail pages.
- Add tag actions, filtered batches, incremental library completion, optional tag creation intake and object filters.
- Group short tag fields in provider requests and retry failed fields independently.
- **Breaking storage change** – run the [offline migration](README.md#upgrading-from-v060) before using an existing schema 2 database.

## 0.6.0

- Optionally translate selected fields when Stash creates scenes. Disabled by default.

## 0.5.2

- Show connection test results in native Stash notifications.

## 0.5.1

- Collapse the plugin settings group by default and open it when targeted by a direct settings link.

## 0.5.0

- Synchronize scene browser-tab titles with Original/Translation display and cached title changes.
- Keep original or native filename fallbacks when title translations are missing, and update after cache deletion.
- Preserve explicit native title templates and stabilize title owners across route/Suspense transitions, without depending on another plugin.

## 0.4.2

- Translate native scene-heading components without recognizing other plugins' classes or sharing presentation markers.
- Preserve independent detail-page composition in either plugin loading order.

## 0.4.1

- Replace the model response boolean with explicit translated, already-target-language and preserve-original results.
- Let the model preserve entire names and identifiers across languages without local classification rules; keep exact originals as successful cached results.
- Retain language checks for already-target-language results, partial field retries and existing caches; reject missing or unsupported result types.

## 0.4.0

- Add confirmed whole-library incremental translation from native Tasks and the plugin manager, with paged preparation, persistent checkpoints and shared active work.
- Skip valid cached and empty fields, revalidate before enqueueing, and preserve existing translations and historical failures.
- Resume submitted work on Web UI entry, navigation, visibility, reconnection and recoverable dispatch failures, with bounded retries and no status polling.
- Rename the manual recovery task to Resume translation queue and explain its limited scope.
- Localize recovery controls and place Complete library translations beside task pagination, with a concise confirmation dialog and cancellation that preserves completed translations.
- Upgrade existing databases without discarding settings or translations; retain existing concurrency and bounded queue batches.

## 0.3.2

- Remove the unused native configuration placeholder so disabled installations no longer show a misleading input.
- Keep the custom management group collapsible and expanded by default without declaring native settings.
- Verify manager mounting, collapse and disable/re-enable behavior on Stash v0.31.1 and v0.32.0.

## 0.3.1

- Support React 17 hosts through a shared store-subscription hook while retaining native `useSyncExternalStore` on newer React versions.
- Fix the blank Stash Web UI caused by mounting translation controls on Stash v0.31.1; recheck snapshots when subscribing and clean up listeners on unmount.
- Cover the legacy subscription path in the existing four-test smoke suite, including translation display and navigation.

## 0.3.0

- Show currently translating scenes in native task queue entries, including studio codes, original titles, detail links and full metadata tooltips.
- Update concurrent scene lists on individual completion through native task events and read-only snapshots, without periodic polling.
- Preserve native progress, stop controls, errors and dispatch-token ownership; handle responsive mounts and discard late snapshots after task completion.
- Set each worker's attempt budget to its captured concurrency multiplied by five, retaining the time limit and scheduling remaining work at the back of the queue.
- Keep active batch concurrency and limits stable when settings change; add regressions for batch boundaries, remaining work, cancellation and queue presentation.

## 0.2.0

- Add provider-specific Chat Completions body parameters shared by translations and connection tests, with protected core fields and sanitized parameter diagnostics.
- Edit request parameters in a recursive typed table with a synchronized, numbered JSON preview, live error underlines and native confirmation-error notifications.
- Preserve numeric precision, summarize top-level and nested item counts, and confirm before discarding unsaved edits.
- Keep the parameter editor compact with viewport-based height limits, internal scrolling and fixed action-button positions.
- Show the logical task ID in task history and constrain long translation-requirement previews.

## 0.1.0

- Translate scene titles and details through an OpenAI-compatible service without modifying original Stash metadata.
- Support original/translated display, on-demand translation, scene actions and previewed batch scopes.
- Manage persisted tasks, retries, translation caches and cleanup in native plugin settings.
- Discover models, test connections, keep API keys private on the server.
- Follow native job events for progress, preserve cached text during refreshes and use native success notifications and deletion dialogs.
- Store data automatically under the actual Stash configuration directory; include Linux amd64 and arm64 backends.
