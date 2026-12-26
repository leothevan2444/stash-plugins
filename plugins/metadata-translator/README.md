# Metadata Translator

Translate scene titles, details, tag names and tag descriptions for browsing without changing the original library metadata.

Release notes: [Changelog](CHANGELOG.md).

Detail-page presentation preserves native title components and composes with independent native scene adapters in either loading order. Neither plugin requires the other or recognizes its private classes or markers.

## Stash compatibility

Supported test targets are **Stash v0.31.1 and v0.32.0**. Use **Metadata Translator v0.3.1 or later** on v0.31.1. Version 0.3.0 calls `useSyncExternalStore`, which the host's React 17 does not provide, and can cause a blank Web UI. Version 0.3.1 adds a subscription fallback; newer React hosts keep their native hook.

Other Stash releases are not guaranteed to work. On **v0.29.3 and v0.30.1**, the subscription fix allows tested display, settings and queue features to work, and isolated backend integration checks pass, but the scene-list batch actions remain unavailable because the native `FilteredSceneList` extension point is missing. Backend compatibility alone does not imply that every UI action works. Development builds and later releases require separate validation.

## Upgrading from v0.6.0

**Migrate your database before using v0.7.0.** Fresh installations require no migration. Existing schema 2 installations need the [offline migration utility](../../scripts/migrate_metadata_translator.py) from this repository. The plugin rejects an unconverted database to prevent mixing scene and tag identities.

1. Finish pending work and disable Metadata Translator during maintenance. Keep a copy of your old plugin package.
2. Run the following commands as the data owner, substituting the Stash configuration directory. Python 3 is needed only for this one-time conversion. The first command inspects the database. The second makes a verified, timestamped backup beside it and converts all six entity columns in a transaction.

```bash
db="/path/to/stash-config/plugin-data/metadata-translator/translations.sqlite"
python3 scripts/migrate_metadata_translator.py "$db"
python3 scripts/migrate_metadata_translator.py "$db" --apply
```

3. Install v0.7.0, re-enable the plugin and refresh Stash. Settings without a tag field selection default to translating tag names. Clear both **Tag translation fields** to turn this off. Explicit selections are preserved.
4. To roll back, stop plugin activity and restore both the old package and the corresponding database backup. Preserve the newer database and any WAL files separately first. Do not reuse newer WAL files with a restored backup. Restoring a backup discards subsequent changes from the active copy.

## Shared tag translations

A tag has one translation per field, source text and language across every scene that references it. The display switch covers scene tag links, tag cards, tag tables and the tag detail header. Editing, merging, aliases, sorting, filtering and native search continue using the original metadata. Native search does not match translated names unless they already occur in the library.

In the filter sidebar and Edit Filter dialog, translated candidates include the original name. Hover over a selected or excluded translation to see its original. Applied filter chips follow the same display switch. Searches, saved filters, IDs and editing forms retain native values. Unresolved names stay in the original language. Filter results reuse the tag translations and on-demand setting after a short debounce.

- Fresh installs select **Name** under **Tag translation fields**. **Description** and **Translate newly created tags** start off. When enabled, on-demand translation may submit selected tag fields even while viewing originals.
- Translating a scene refreshes its selected scene fields and fills in missing translations for currently linked tags. Batch translation and new-scene intake also fill gaps. Later tagging can be covered by browsing or library completion.
- Use **Translate** on a tag to refresh its selected fields everywhere. Deleting a scene translation leaves tags intact. Deleting a tag translation affects all references to that tag.
- The Tags toolbar supports selected tags and all matching pages. Library completion includes unlinked tags and shows separate counts before confirmation. Select the object type on **Translations** to filter the results.
- The provider receives only the selected tag text under temporary numbered keys such as `tag_1_name` and `tag_2_description`. First attempts can share one request for up to 30 fields within a 12,000-byte source budget. A larger individual field runs alone. Failed fields retry separately. The existing result rules apply.

## Installation

Install **Metadata Translator** from this repository's plugin source, then refresh the browser:

```text
https://leothevan2444.github.io/stash-plugins/main/index.yml
```

The package includes Linux amd64 and arm64 backends. It needs no additional container, Python interpreter, database server, or HTTP service. Other operating systems are not included in this release. Local installation testing uses `http://source:8080/main/index.yml` after `make accept`.

## Configure the service

Open **Settings → Plugins**, expand **Metadata Translator** and select **Settings**. The native plugin section contains the complete task, translation, and service-settings interface.

1. Choose **Translation language**: **Follow interface language** or any language offered by Stash under **Settings → Interface → Basic settings → Language**. This single selection controls the translation target.
2. Use **Edit → Confirm** to set an OpenAI-compatible **API base URL**, such as `http://ollama:11434/v1`, and a model name. Use **Fetch models** to retrieve the service’s full list and confirm a selection, or use **Edit** to enter a model manually. Listing requires a saved URL but does not require a configured model. The backend appends `/chat/completions` for translation. Addresses are resolved by the Stash server/container, not by the browser.
3. Use **Edit** on **API key** if the service requires one. Confirming a blank value removes the saved key; cancelling leaves it unchanged. The saved key is never returned to the browser; only its configured state is shown. The backend stores the API key independently of the service URL. Changing the API base URL keeps the saved key configured and uses it with the new address until you replace or clear it.
4. Use **Test connection** to send a small synthetic example to the saved service. Results appear in native Stash notifications; changing settings clears the previous test result. Switches, language selection, and field checkboxes save immediately. Text and numeric settings use native edit dialogs and save only on confirmation; there is no separate Save button.

The default timeout is 60 seconds, concurrency is 2, and maximum retries is 2 (up to 3 attempts). Timeout can be 5–300 seconds, concurrency 1–8, and retries 0–5. Additional translation requirements supplement the fixed fidelity and JSON-output rules; they do not replace the output contract. Their setting row shows at most two preview lines; the edit dialog preserves the complete text.

**Scene translation fields** provides **Title** and **Details** checkboxes, matching Stash’s native naming (简介 in Chinese). The stored field key is `details`. Both are selected initially; at least one must remain selected. This preference applies to on-demand translation, batch work, and scene-detail translation. Existing previews retain the fields shown when they were created. A per-field retranslation action in the translation manager still targets that specific field.

**Translate newly added scenes** is off by default and independent of on-demand translation. Enabling it sends the selected nonempty fields of newly created scenes to the configured provider when missing from the cache. Follow interface language uses Stash's saved interface language. Existing scenes and subsequent metadata edits do not trigger this action. Configure the endpoint and model first. New scene IDs wait for a configured worker if necessary. Disabling the option drops unclaimed IDs and leaves submitted jobs intact.

On-demand translation is **on by default**. With a configured provider, any visible selected field without a valid translation is eligible, including earlier failed/stale/canceled work, in both Original and Translation display modes. Existing queued/running work is reused. Each field is automatically submitted at most once per page visit; reopening the view or changing provider settings permits another attempt, preventing an unlimited retry loop while a page remains open. Display mode only changes which text is shown. Requests contain titles/details, not media files, file paths, or fingerprints. Services may charge for retries after a timeout or interrupted request, even when the earlier result was not received.

## Additional request parameters

**Additional request parameters**, above **Test connection**, opens a table tree editor with a fixed **Object** root. **Key**, **Type** and **Value** appear once in the table header; keys and text values edit inline on a single line, without separate form fields. Type icons appear before each key; arrays use the cubes icon. Table cells have visible dividing borders and native dropdown options use paired system foreground/background colors for readable contrast. A read-only, formatted JSON pane on the left has line numbers and a distinct background. It mirrors every draft edit, including empty/duplicate keys, protected names and incomplete number literals, while preserving exact numeric text. Syntax errors, missing values, blank/duplicate keys, type mismatches and protected fields are marked live with wavy underlines. Hover an underline for the diagnostic. Invalid drafts remain visible as edited; they may temporarily be invalid JSON and cannot be saved until corrected. Preview generation does not reuse older valid content. Line numbers are excluded from copied JSON. On narrow screens the preview stacks above the horizontally scrollable table. The native type dropdown is ordered Object, Array, String, Number, Boolean, Null. Objects and arrays can be expanded/collapsed and have an **Add item** action at every nesting level; their Value column shows the direct child count. Object children have editable keys; array children show read-only `Item[0]`, `Item[1]`, etc. Deleting array items updates their indexes. The root cannot be renamed, deleted or changed to another type. Boolean values use a true/false dropdown and Null needs no value. String values are entered directly without JSON quotes. Enter finishes inline editing; pasted line breaks become spaces. Existing stored line breaks remain preserved. The setting row summarizes both top-level parameters and the total number of non-root nodes, including every nested container and array item exactly once; removing all root children sends no extra parameters. Existing JSON settings open as typed rows without losing large-integer precision.

Confirm-time validation and server save errors use Stash's native error Toast. The dialog remains open with its draft for correction or retry; pending saves disable editing, repeated confirmation and dismissal. Other settings keep their existing feedback behavior.

The window grows with content, with an overall maximum of `calc(100vh - 2rem)` on desktop and `calc(100vh - 1rem)` on narrow screens. Height stays automatic, so short drafts keep a compact window. The editor overrides the native body-only cap: at the window limit, the body shrinks and scrolls while the title and footer remain visible. The JSON pane separately caps at 65vh (12rem on narrow screens), and the table caps at 70vh, with independent scrolling. The action column is to the right of Value with fixed slots (Delete on the left, Add on the right). Missing actions leave their slot empty: the root has Add only, non-root Object/Array rows have Delete followed by Add, and primitive rows have Delete only. Expand/collapse arrows are separate, before the key.

For DeepSeek thinking mode, for example:

```json
{"thinking": {"type": "disabled"}}
```

Use `"enabled"` to request thinking instead. For an OpenAI model that supports reasoning effort:

```json
{"reasoning_effort": "medium"}
```

These are separate examples; use parameters supported by your service and model. Values are merged directly into the HTTP Chat Completions body, preserving nested objects, arrays, numbers, booleans and nulls. Do not wrap them in SDK-specific `extra_body`. No model-name heuristics rewrite provider-specific values. Parameter names and values are ordinary settings returned to the browser, so keep credentials in the dedicated API key setting.

The plugin rejects overrides of `model`, `messages`, `stream`, `stream_options` and `n`, unsupported tool/function-calling fields (`tools`, `tool_choice`, `parallel_tool_calls`, `functions`, `function_call`), and transport/SDK fields (`extra_body`, `base_url`, `api_key`, `headers`, `extra_headers`). URL, model and API key have dedicated controls. The editor rejects blank or duplicate keys within the same object and values that do not match the selected type. Identical keys in different objects are allowed. Confirm validates collapsed descendants too and reveals invalid fields. Both browser and backend validate before accepting settings; invalid JSON or conflicting fields are reported rather than silently ignored. If the current draft differs from the opened configuration, Cancel, the header close button, Escape and backdrop dismissal open a native discard-confirmation dialog. Continue editing retains the draft; Discard changes closes without saving. Unchanged drafts, expansion/collapse and edits fully reverted to their original values close directly. Type changes are tracked even when draft JSON text happens to match, and invalid drafts are protected too.

Manual, on-demand, batch and retry translations and **Test connection** share these parameters. Model discovery (`GET /models`) does not use them. A successful connection test verifies accepted requests and valid final translation output; a service may silently ignore an unsupported parameter. Only final response content is parsed; reasoning content is not used as a translation. HTTP 400/422 diagnostics identify a rejected configured parameter when the service supplies a recognized `error.param`; otherwise they show a general configuration hint without exposing raw provider text or parameter values.

Changing the URL or model preserves the JSON. Changing parameters clears the connection-test result and allows another on-demand attempt for missing fields. Active workers keep their captured configuration; subsequent worker batches use the saved settings. Successful cached translations remain available. Use **Translate** to generate a fresh translation with the new parameters; parameter edits do not automatically retranslate the library.

## Model result contract

The model decides how each requested field should be handled. The plugin does not add local name, identifier or language-detection rules to choose a result. User-message input remains `{"target_language":"zh-Hans","fields":{"title":"Example series"}}`; system instructions and any configured additional requirements accompany it.

Each field in the model's JSON response uses `source_locale` and one `result`:

| Result | Meaning | Text |
| --- | --- | --- |
| `translated` | Translate the field into the requested language, retaining names and identifiers within it. | A non-empty `text` is required. |
| `already_target_language` | The original is already compatible with the target language. | Omit `text`; the plugin validates language compatibility and uses the original. |
| `preserve_original` | The entire field should remain unchanged, such as a name, series name, identifier or content without natural language. | Omit `text`; the plugin uses the exact original regardless of its source language. |

For example, `{"title":{"source_locale":"en","result":"preserve_original"}}` is valid for a model-preserved English series name with a Chinese target. A descriptive sentence containing a name should use `translated`, with the name retained inside the translated sentence. Preservation is not a refusal or error fallback. Refusals, missing/unknown result types and malformed translations still fail normally. The old model-output `translated` boolean is no longer accepted on its own; additional requirements must not prescribe the old schema.

Both unchanged results are cached as successful original-text markers, so they are skipped by subsequent on-demand and library-completion requests. Existing translations and unchanged markers remain valid; this update does not clear caches or automatically retry historical failures. The response classification is not stored as a separate database field. Retry a previously failed field explicitly to use the new protocol.

## Original and translated display

The top-right **language icon + Original / Translation** button switches display in the current browser, using the same button style as native Stash navigation. Its label and pressed state indicate the current mode; the tooltip includes the target language. It starts in original mode, remembers your choice, and synchronizes that choice across the browser's tabs. Other browsers/devices keep their own display preference.

The display overlay enhances grid cards, home sections using those cards, and scene detail headings/details, including the browser-tab scene title. List and preview wall display, other entity types, and original editing fields remain unchanged. It does not write translations into Stash's GraphQL cache.

Scene browser-tab titles follow the same display switch and cache as the detail heading. The native scene/site suffix and any explicit native title template are retained. Missing title translations keep the original title or Stash's filename fallback; arriving or deleted translations update the tab without a reload. No additional translation request, title observer or polling is introduced. Leaving the scene resumes the native page title.

Missing or failed translations fall back to the original text. Visible fields share batched lookups when translated display or on-demand translation is active. Switching display modes does not change automatic-translation eligibility. Revalidation keeps valid cached text visible until replacement data arrives, so clicking Translate does not briefly restore the original.

Target languages are independent of the display switch. Chinese interface aliases resolve to simplified or traditional Chinese. Region-specific targets prefer exact matches and may fall back to an equivalent language/script without a region; simplified and traditional Chinese are never substituted for each other.

JAV Enhancer is optional. When both plugins are installed, codes, performers, preview behavior, and selection remain under JAV Enhancer's presentation rules; Metadata Translator adapts only the title and details. Both plugin loading orders compose through native elements retained in public React children, with no shared markers or private class recognition.

## Manual and batch translation

Scene details provide a native **Translate** icon immediately before the play counter. It always requests fresh translations for the configured scene fields, even when cached text exists. Valid cached text remains visible until a replacement succeeds. The button retains its language icon, with a small clock overlaid at the upper right while any translation field for this scene is queued and a small spinner in the same position while running, and stays disabled until the work finishes. This includes tasks created elsewhere, across target languages and source versions, independently of display mode or on-demand settings. Native job events reconcile status without polling. Repeated requests for the same active field share existing work.

**Delete translations** is available in the native **More** menu. Task history is available in **Settings → Plugins → Metadata Translator → Tasks**. Deletion opens a confirmation dialog and removes this scene’s title/details caches for the current target language and its generic-language fallback, including old source versions; other scenes/languages and original metadata remain unchanged. In-flight results are fenced out. Deleted fields are not immediately regenerated in the same view; a later page visit can translate them again if on-demand translation is enabled.

Scene browsing shows **Batch translate** in normal browsing mode. It handles all scenes matching the current filters across every page, without requiring a selection. When native selection mode is active, **Translate selected** replaces it and handles only checked scenes. Both use the configured translation fields. A native modal opens with the scope, target language, and fields. Confirm to submit, or cancel without creating a task. Toolbar controls keep their layout while the dialog loads. The preview freezes the scene IDs and expires after 10 minutes. Clearing the filters selects the whole library's scope. New scenes added after preview are not included in that batch.

## Manage tasks and translations

Open **Settings → Plugins → Metadata Translator**. There is no separate management entry in the navigation bar. The management interface uses native tabs and settings controls within the plugin section. Long content scrolls inside a compact panel, keeping the tabs and page controls in place:

- **Tasks** starts with a Task ID column matching the unique ID in task details. Long IDs are shortened visually, with the complete ID in the native hover tooltip. This is the logical translation task ID, independent of native worker dispatch tokens. It provides paginated tasks, completed/failed field counts, per-field errors and attempts, cancellation, and retrying failed fields.
- **Translations** provides paginated cached fields with text, scene ID, and language filters, expandable original text, stored translations, retranslation, and deletion.
- **Preview stale/orphan cleanup**, fixed in the pagination footer, lists the number of translations whose original field changed or whose scene disappeared. Cleanup requires confirmation and rechecks the sources before removal.

Deleting a translation clears its cache and prevents an in-flight result from recreating it. A later page visit may generate it again if on-demand translation is enabled. Historical failure is not an eligibility restriction; per-view deduplication prevents continuous submissions after a fresh failure. Successful cached fields and active work are reused, and previous task history remains unchanged. **Retranslate** additionally forces fresh generation of successful fields.

Scene translation deletion, single-field deletion and cleanup completion use Stash’s native success Toast. Single-field deletion opens a native confirmation dialog showing scene, field and language; cancel does not delete, errors remain inside the dialog for retry, and pending deletion blocks dismissal and repeated submission.

Task details open in a native dialog, with field status, attempts and errors; pending task details update automatically. Cleanup preview, scope confirmation and errors also stay in a native dialog; nothing is deleted until confirmation. Canceling a loading preview discards its late response.

Task retry/cancellation and per-field retranslation failures appear next to the affected row, can be dismissed and clear after 20 seconds (paused during hover or keyboard focus). Switching tabs clears transient management errors. Read/synchronization failures appear inside the active tab. Dialog errors remain in their dialog with a retry or preview action.

Unfinished tasks have a **Cancel task** action in task history, including whole-library preparation. It stops their remaining fields and retains completed translations. Work shared with another active task continues for that task. A request already sent to the provider may still complete, but its result is discarded for cancelled fields; cancellation does not promise to undo provider billing.

Tasks and translations show 50 entries per page; the 51st entry starts page two. Title and Details count as separate translation entries. Pagination controls remain in the footer and disable unavailable directions. Empty feedback containers do not reserve vertical padding, and each tab starts with compact top spacing.

**Scene labels in management** selects scene ID (default), studio code or the original library title for scene links in task fields and cached translations. Every scene tooltip contains scene ID, studio code and original title regardless of the selected label style. Metadata is read in batches in all label modes; missing values, deleted scenes or metadata-read failures fall back to scene ID. Empty metadata uses explicit placeholders in the tooltip. This display setting does not send additional data to the translation service.

The management page has no refresh button. Lists and settings synchronize on tab entry and when returning to the browser page. Stash’s native `jobsSubscribe` WebSocket events refresh tasks, fields and translations as work progresses, without periodic status queries. The backend emits standard Stash progress messages when a parallel work group starts and whenever an individual scene finishes. Opening a page, returning to it or coming back online performs a fresh read to catch up after missed events. Configuration reads pause while editing a native setting, choosing a model or saving, then resume with a fresh read. Stale responses are discarded. List synchronization preserves the current page and applied filters; switching tabs starts on page one. Refresh errors appear in the existing feedback area and are retried on the next synchronization event.

Lookup responses expose current work independently of cached text, so the scene Translate button reports queued/running work even while an older translation remains visible. Submission receipts provide pending field keys immediately; native job events reconcile completion, including manual work in Original mode with on-demand translation disabled.

The Original/Translation toggle keeps a stable language icon while event-triggered metadata reads run in the background. Its tooltip reports queued/running fields and its accessible busy state reflects outstanding work. Stash’s native task indicator separately represents its own task queue.

The plugin ID, management anchor, storage directory and browser preference keys use `metadata-translator`.

## Missing or incorrect model configuration

Model discovery explicitly calls `GET {base_url}/models` from the Stash backend using the saved API key when configured. It reads OpenAI-compatible `data[].id` entries without sending library metadata. Lists are fetched only on request and are not persisted. Empty lists, unsupported endpoints and errors preserve the current model; manual entry remains available. A listed model may not support Chat Completions or the required translation output.

Saving a model name does not verify its availability with the service. Use **Test connection** to check the saved connection with synthetic text. Stash displays results in native notifications. Failure hints distinguish authentication, access permissions, recognized model errors, quota/credit exhaustion, rate limits, endpoint/protocol errors, service failures, DNS, connection refusal, certificate verification, timeouts and blocked redirects when identifiable. HTTP failures retain their status code. Standard provider `error.code`, `error.type` and `error.message` fields are classified into locally authored hints; raw provider text, credentials and private URLs are never displayed. Unrecognized failures use a general diagnostic. A generic HTTP 404 cannot conclusively distinguish an incorrect URL from an unavailable model.

- An empty model disables new automatic submissions. Connection tests and manual submissions fail locally with a configuration error; no model request is sent. A batch scope can still be previewed before confirmation is rejected.
- A non-empty but invalid model name is sent to the provider. HTTP 400/401/403/404 responses fail without automatic retry; HTTP 429, server errors, transport failures, timeouts and malformed output follow the task retry budget. Connection tests make one attempt and show the result in the existing test row. Provider rejections are recorded per field; remaining queued scenes continue.
- Valid cached translations remain available. Missing or failed fields display the original. After correcting configuration, explicitly retry failed fields; simply editing the model does not retry failed tasks or invalidate successful translations.

## Queue and restart behavior

The Go backend runs as a Stash Raw Plugin, not a daemon. Short operations query storage or submit work; model requests run in the native Stash task queue, shared with scans and other queued work.

Each worker captures the configured concurrency when it starts and allows at most `concurrency × 5` scene/target-language processing attempts (including retries). With the default concurrency of 2, the limit is 10; concurrency 1 allows 5, and concurrency 8 allows 40. The worker stops starting new groups after 30 seconds, waits for active requests to finish or time out, and schedules remaining work at the back of the queue. The time limit or insufficient pending work can leave a batch below its attempt limit. Configuration changes apply to subsequent workers; the active worker keeps its captured concurrency and limit. A database lease guards global concurrency.

On the native Tasks page, Metadata Translator queue entries show each currently translating scene using its studio code and original title, with an ID fallback and a link to its detail page. Tooltips include all three identifiers. Concurrent scenes appear together; completed scenes leave the list individually. Native progress, stop controls and errors remain available. This display synchronizes through native WebSocket events and a read-only snapshot, without periodic polling. It requires the plugin UI; other API clients still see the dispatch token in the original task description, which is retained for reliable worker recovery.

Retry submissions deduplicate scene IDs before calling Stash, including tasks where both title and details failed. Stash queries also deduplicate IDs at the API boundary. Stash HTTP, duplicate-ID, schema, missing-record and malformed-response errors use sanitized diagnostics rather than exposing raw GraphQL messages.

Tasks and attempt counts survive restarts. While the plugin UI is enabled, Web UI entry/navigation, returning to a visible page, browser focus, network recovery, subscription reconnection and native worker completion request recovery of already-submitted work. Dispatch failures use bounded retries (1, 2, 5, 10 and 30 seconds); interrupted native workers have a separate, persisted limit of three automatic recoveries. A successful worker clears this streak; after repeated interruptions, inspect Stash logs and use the manual recovery task to reset it. There is no periodic recovery polling, startup hook or independent scheduler. A browserless Stash restart still needs another plugin invocation before work resumes.

**Settings → Tasks → Metadata Translator → Resume translation queue** is a fallback when submitted work stops progressing. With the plugin UI enabled, its heading, button and help text follow the interface language (English or Chinese); the backend task name remains stable. It reconciles an interrupted worker and schedules remaining pending fields. It does not scan the library, overwrite valid cached text, or automatically resubmit cancelled or terminally failed fields. Use task-history retry or a new explicit submission for those fields. Already-sent but unconfirmed requests retry within their saved budget and can incur repeated billing. Stopping a native worker cancels pending translation work; automatic recovery respects that cancellation and retains completed task history.

## Complete library translations

Open **Settings → Tasks → Metadata Translator → Complete library translations…**, or use the same action beside the pagination controls in the plugin manager’s **Tasks** tab. This covers every scene, independently of the current page, selection or filter. It uses the target language and Title/Details selections from plugin settings at preview creation; changing settings later does not alter that preview.

Preparation reads scene IDs and metadata in pages of 200 and saves its progress. A native worker processes at most five preparation pages before yielding, subject to its existing time limit. No new provider requests are created by previewing. The dialog shows the target language, selected content, library size and scenes needing translation; existing translations are kept. The ready preview expires after ten minutes; canceling or closing discards it. Already-submitted translation tasks can continue while a preview is prepared.

Confirm before any new translation work starts. Valid translations for the current source and target language, including unchanged-language results and generic-language fallback caches, are preserved. Missing fields with historical terminal failures can be submitted again by this explicit action; old task history is retained. Work already queued or running is reused. Source and cache are checked again while enqueueing, so actual task counts can differ from the preview. Scenes added after the captured upper ID are excluded; deleted scenes are skipped.

Confirmed preparation appears in task history as **Preparing**, with enqueue progress and cancellation. Large libraries are added in checkpointed pages instead of one long request or transaction. After preparation, the existing concurrency, retry budget, `concurrency × 5` batch limit and native queue fairness apply. Cancel confirmed work from task history or stop the native worker. Empty or already-complete libraries need no translation submission. Existing databases upgrade automatically without clearing settings or cached translations. Older plugin builds supporting only schema 1 cannot read an upgraded database.

## Data and credentials

Stash supplies its actual configuration directory to each backend invocation as `server_connection.Dir`. Metadata Translator automatically stores its data in a dedicated subdirectory, separately from installed package files:

```text
<Stash configuration directory>/plugin-data/metadata-translator/
  translations.sqlite
  secrets.json
```

There is no manual data-directory setting or additional location lookup. With the official Docker layout, the path is `/root/.stash/plugin-data/metadata-translator/`. A deployment using `/config` instead automatically uses `/config/plugin-data/metadata-translator/`. Native installations use their actual Stash configuration directory in the same way. `PluginDir` identifies installed plugin files and is not used for runtime data.

The directory is private (`0700`); database and credential files are `0600`. Back up this directory with Stash configuration, using a SQLite-aware backup or stopping Stash first so active WAL data is included. Stash's access boundary applies; the plugin does not add separate user roles or protect secrets from the server administrator.

Upgrading or uninstalling the package does not remove this directory. Container updates preserve it when the Stash configuration directory is persistently mounted and reused. The local development and acceptance instances keep their data under `.local/dev/config/plugin-data/metadata-translator/` and `.local/accept/config/plugin-data/metadata-translator/` respectively. No extra plugin-specific mount is needed. Disable/uninstall through Stash and refresh the browser to remove loaded UI patches. Data cleanup is explicit and does not modify original scene metadata.

## Development

Use Go 1.24.4+, Node.js 24, Python, and the repository's Docker-based Stash workflow:

```bash
make setup
make check test build
make dev
make test-ui
make test-integration
make accept
```

`make build-backend` cross-compiles both Linux binaries into the ignored `bin/` directory. Source lives in `backend/metadata-translator/`; binaries and local databases must not be committed. Plugin packaging includes the generated binaries and accounts for backend source changes in package versions.

Automated backend and Raw Plugin process tests use local synthetic Stash/model services. Browser tests use synthetic library responses and mocked plugin operations. They do not send actual library content to a translation provider. `make test-integration` also launches a disposable real Stash instance to verify its task queue and interrupted-request recovery. It reuses the pinned Stash image when cached and downloads it when missing, without requiring `make dev` or `make test-ui` first. Docker startup failures report their original error output. The native UI integration is tested against the repository's pinned Stash image; themes or upstream component changes may require new adapters.

See the [design document](../../docs/metadata-translator-design.md) for protocol and module boundaries.
