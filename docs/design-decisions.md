# Adopted design decisions

This record summarizes product and engineering decisions agreed during project development, checked against the current implementation. It preserves intent that a directory listing or source reading alone would not explain. It is a set of defaults for future work, not a transcript or an instruction to expand every feature. New explicit user direction can revise these decisions; update this record and the affected contract when that happens.

Read [the root Agent guide](../AGENTS.md) for the workflow, [frontend guidance](../plugins/AGENTS.md) for interaction rules, and [backend guidance](../backend/metadata-translator/AGENTS.md) for lifecycle invariants. The plugin READMEs describe user-visible behavior; [the Translator design](metadata-translator-design.md) specifies its contracts.

## Collaboration and implementation style

- Communicate in Chinese; maintain new repository documentation and comments in English. UI text follows the host locale and supports English/Chinese. Do not translate user-supplied drafts or media data as a cleanup side effect.
- The user expects work to be carried through to a concrete, tested result. A discussion request calls for judgment and tradeoffs; an execution request authorizes the agreed implementation without another confirmation cycle. Ask only for missing decisions or genuinely new authorization, not routine reversible implementation choices.
- Favor small modules with clear product responsibilities and reuse existing controls/patterns before adding abstractions or dependencies. Larger scope and broader names must correspond to real product scope, not cosmetic churn.
- A commit request is not a push or deployment request. Report validation, commit/hash, remaining work and actual update/publish status separately. Do not claim installation availability just because source was committed.
- Investigations should find the concrete cause from history, logs and current records. Distinguish confirmed evidence, reasonable inference and unavailable data. Preserve unrelated work and user-created files.

## Native integration and readable UI

Keep plugin groups collapsed by default on the Plugins page. Direct links to a specific settings group may expand that group.

The plugin should feel like part of Stash. This led to native settings groups/tabs, Bootstrap controls and dialogs, native icon/button styles, native menus and Toasts instead of a separate application-style management page. It does not justify replacing native playback or navigation.

Management space is intentionally compact: centered tabs, little top padding, stable layout when switching tabs, constrained content scrolling and list-level actions beside pagination. Hints explain the action rather than defaults or implementation. Long prompts/parameter values show summaries and open an editor; long feedback wraps without pushing buttons out of alignment.

The user-facing whole-library action is **Complete library translations… / 补全媒体库译文…**, with **Start translation / 开始翻译** on confirmation. Its dialog shows target language, content, library size and scenes needing translation. **No missing translations to complete. / 没有需要补充的译文。** covers empty/unneeded scopes without incorrectly claiming that every field already has a translation. Cache counts, worker phases and other internals belong in developer diagnostics, not the normal confirmation flow.

Use native Toasts for completed one-off actions and connection test results, including actionable diagnostics on failure. Keep validation and list errors beside their controls. Avoid persistent cross-tab error banners and noisy notifications for background reads.

The parameter editor evolved into a recursive root-object tree/table with a synchronized read-only JSON pane. The preview must show the actual draft, including invalid intermediate edits, rather than silently normalizing it to valid JSON. Preserve numeric precision, report validation with native feedback, bound editor height and confirm before discarding real edits. Do not reintroduce a flat key/value-only editor or raw editable JSON as the sole interaction.

## JAV presentation

JAV Enhancer broadened beyond scene cards to include scene details. Keep independent feature modules and read-only presentation; do not reintroduce scraping, copy buttons or unrelated quick-navigation features merely because the plugin's name is broader.

The native studio code is authoritative. Grid overlays must coexist with native selection on both list pages and reused home cards. Keep static positioning across selection states: unselected/non-hover shows normal code; selected/non-hover shows blue code; hover exposes the corresponding native checkbox and hides the code, subject to the documented upper-right-code behavior. The reason is to retain selection without shifting home-card presentation. See [the exact layout contract](../plugins/jav-enhancer/README.md#grid-cards) before changing CSS.

Grid and preview-wall performers are linked, comma-separated and limited by available one-line space, not an arbitrary two-person cutoff. The list retains its native performer-column behavior. Theme compatibility is a tested scope, not a promise for every stylesheet.

## Translation ownership and explicit actions

Metadata Translator stores independent scene and tag identities. Manual scene translation refreshes scene fields and fills only missing linked tag fields. Tag names are selected by default, including when upgrading settings without a tag field selection. An explicit empty selection disables tag translation. Tag descriptions are opt-in. Only an explicit tag refresh replaces shared translations. Keep edits, merges, hierarchy, native search and selection original. Use the offline database conversion for existing installations.

Translations augment browsing; Stash's stored title/details and edit forms remain original. Original/Translation is a display preference, not an automatic-work switch. On-demand work defaults on and is eligible whenever a visible selected field lacks a valid result, even after historical failure. Per-view deduplication prevents immediate retry loops; it is not a permanent failure blacklist.

The target language is one selector: Follow interface language plus Stash's native language options. Selected fields are settings checkboxes. This replaced separate follow/fixed switches and toolbar field pickers because one direct setting explains the behavior better.

The scene Translate action always refreshes requested fields, retaining old cached display text until a replacement commits. Its queued/running state must reflect persisted work from any entry point, not just the current click. Separate Retranslate and translation-task navigation buttons were removed; deletion lives in More and does not need an alarming red style. Detail players must not remount or show an original/translation flicker during refresh.

Model discovery is optional; users can always enter a model manually. A second client-side model search feature was removed. API key status exposes only configured/unconfigured, and changing provider URL does not erase or bind the saved key. Additional request parameters are user-controlled typed JSON values, not automatic provider presets.

Data location is discovered from Stash's actual configuration directory. A manual data-path option and its directory-switch machinery were rejected in favor of the host-supplied location. Package updates must leave plugin state outside the installed package. This does not forbid a justified transactional schema upgrade that preserves data.

## Model decisions instead of local guesses

The model alone decides whether a field needs translation, is already the target language, or should remain an original name/identifier. The user explicitly rejected adding local title/name/identifier recognition for this choice.

The explicit `result` protocol separates `translated`, `already_target_language` and `preserve_original`. The distinction matters: a foreign-language series name can legitimately remain original, so preservation must not fail a source/target language equality check. Do not turn every model skip or refusal into success. Use exact original text for successful non-translation results and cache them through the existing unchanged marker. Mixed descriptive prose still requires translation with names retained. See [the model contract](../plugins/metadata-translator/README.md#model-result-contract).

## Scheduling and progress

Retain cross-scene concurrency. A proposal to submit each scene as a separate native queue task was not adopted; it would trade concurrency and queue fairness for a more readable label. Instead, native task presentation shows current scenes and preserves native controls and internal ownership tokens.

The accepted batch limit is **captured concurrency × 5**, with the existing time limit and requeueing behind other native work. It replaced the idea of a fixed 40-scene cap. A batch is an internal bounded execution unit, not the same thing as a logical translation task or one HTTP request. Settings edits affect later batches, not the active snapshot.

Backend-persisted state owns task lifecycle, shared fields, attempts, generations and cancellation. Cancelling a task stops its remaining work, preserves completed translations and does not cancel work another active task still needs. A request already sent cannot be promised a billing rollback. Native FINISHED can coexist with an abnormal plugin exit; reliable recovery uses persisted ownership/cleanup evidence as well as the native label.

New-scene translation is opt-in and independent of browsing. Use the selected fields, resolve the server interface language when following Stash, and preserve existing translations. Hide the informational hook summary in Metadata Translator settings. Keep both native hooks registered and expose their independent switches.

Normal progress uses native job subscriptions and event-driven reconciliation. Resume translation queue is a documented fallback for submitted work that has stopped, not a regular required step, full-library scanner or automatic resurrection of terminal failures. Repeated interruption recovery is bounded and persisted. Do not add an always-running daemon or recurring polling just to avoid the browserless restart limitation.

Whole-library completion is explicitly incremental and confirmed. Preview and background preparation can read the full scope but cannot silently create new provider work. Existing valid results, empty text and active shared work are handled without redundant requests. Large libraries require bounded pages/checkpoints and safe cancellation/late-response handling, not one huge client request or transaction.

All scene-label modes retain tooltips containing ID, studio code and original title. Logical task IDs remain visible for traceability; native random dispatch tokens are retained internally for ownership but are not the normal progress label.

## Validation, publishing and safety

Routine GitHub CI was deliberately reduced because full browser runs were too slow and brittle for every push. Keep fast checks plus the small smoke suite automatic; reserve full browser/integration validation for substantial changes, compatibility claims and explicit release validation. Fix real synchronization/selector/runtime issues rather than hiding failures with blanket retries or weakening assertions.

The support targets are v0.31.1 and v0.32.0, not every version above a guessed minimum. React 17's missing `useSyncExternalStore` caused a real blank UI and requires the existing fallback. Backend success does not establish frontend patch support. Preserve honest limitations for older releases, custom themes and arm64 runtime testing. Broad capability/error-isolation architecture remains a proposal in [the compatibility document](plugin-compatibility.md), not completed infrastructure.

Automatic publishing from a successful checked `main` artifact was adopted so users do not need to remember a manual deploy after every push. Full release validation remains available separately. Another instance can install only the package actually deployed to its configured source; check Actions/Pages/package versions before claiming it has the latest code.

Use disposable synthetic services for tests and inspect persisted evidence for live failures. Read-like operations may schedule work. Do not retry user media against an external model, alter a real instance or clear its cache as an unannounced diagnostic step. Never infer exact provider requests/billing or missing raw responses from a retry counter.

## Proposals and future changes

Only the two plugin directories listed in the root guide establish implemented plugins. User-supplied integration drafts, including future companion-plugin concepts, require verification of the actual external API and implementation before being described as shipped. Do not copy a scheduler or business database into a UI companion merely because another service's concept appears in a draft; establish the data owner and product scope first.

When a new discussion changes a decision, record the final behavior, its reason, scope and validation. Remove superseded runtime/documentation claims rather than accumulating conflicting options. Keep current guidance separate from dated validation records and deployment observations; do not persist credentials, real media details or transient container state in this document.

## Independent native scene presentation

JAV Enhancer and Metadata Translator must work independently and compose through Stash's native display elements. Preserve native title components in public React children; do not introduce shared presentation flags, cross-plugin CSS selectors, global registries or loading-order dependencies. Adapt read-only display nodes without changing source metadata or invoking opaque component implementations.

Browser-tab enhancement composes through native title content and templates: JAV Enhancer decorates the template with the studio code, while Metadata Translator adapts the displayed title and preserves explicit templates. Both independently retain native owners in public React children. Neither writes `document.title`, observes another plugin or introduces polling. Native scene labels and configured site titles are retained; missing translations use native original/filename fallbacks.

React 18 can render native Helmet instances before a suspended scene commits. A no-plugin v0.32.0 control reproduced a stale scene title after navigation. Delay scene title owners until layout commit, reset on Suspense hide/reveal, and key their mount to the native route. Capture the native scene suffix on an owner without an explicit template so ancestor registration order cannot change the active scene suffix. These changes are limited to the scene title subtree; preserve player identity and do not patch the host's global title registry. The native non-scene fallback can include the scene-section label or only the site title; the plugin must remove its scene code/title when leaving details.

JAV Enhancer exposes a native plugin setting, **Show code in browser tabs**, enabled when unset. Disabling it restores native title behavior without changing cards, visible headings or independent title-display adapters. Use native BooleanSetting and automatic saving; keep its default and English/Chinese text consistent with runtime behavior.

## WhisperJAV Headless Companion

- Offer library completion after confirmation on both task pages. Opt-in scene creation automation generates missing originals only, using the regular batch queue. With no explicit source language, skip existing sidecars conservatively. A stopped service retains unclaimed IDs. Disabling automatic generation clears them.
- Stash owns file selection and sidecars. Headless owns recognition, translation, model configuration and scheduling. Upload only extracted audio or the selected subtitle. Never upload video. Tag new uploads with the fixed source label Stash and name them using the studio code or scene ID. Keep library tags private and preserve upload metadata across retries.
- The packaged Go backend persists tasks under the Stash configuration directory. Background sync defaults to enabled and honors explicit stops across restarts. Require no additional scheduler. Use a nonblocking singleton lock across coalesced browser events, task actions and the Scene.Create.Post hook. Stash waits for hooks, so avoid update hooks and keep network, scanning, queue dispatch and media processing out of the hook. Revisit startup recovery when Stash exposes an appropriate lifecycle event.
- Execution and local save status are separate. Preserve complete originals after translation failure and retry local delivery independently. Never silently replace an existing caption.
- Use the native scene Subtitles tab for file management and reading. Keep generation and translation parameters in dialogs. Offer one generation dialog with translation checked by default and a separate action to translate an existing subtitle. Preserve standard filenames and store source attribution separately from task history. Always check directory access before submission and save complete results beside the selected video.
- Use native setting rows with per-field saves. Report timer availability independently from provider connectivity and individual subtitle saves.
- Read and compare tracks by overlapping timestamps. Limit editing to cue bodies, verify the source hash and media identity before writing, and retain backups. Keep the player mounted and let Stash handle seeking.
- Use batched indexed caption data on home and grid cards. Verify files only in the scene workflow.
- Anchor the subtitle shortcut to the native toolbar independently of other plugins. Keep the icon visible with a queue, execution or success badge. Open scene task history with a regeneration action, or generation directly if history is empty.
- Use one selectable file list for reading and comparison. Prefer the native default track without changing player settings. Allow deselection, pause following temporarily on scroll and edit one cue at a time.
- Keep a single native batch subtitle action. Selection takes precedence over all filtered pages. Freeze membership at preview, reserve work only on confirmation, and recheck primary files before upload. Generation never uploads a pre-existing subtitle. Translation and completion explicitly opt into that input.
- Bound local extraction to 1–5 videos per native worker, defaulting to one. Serialize uploads and subtitle delivery. Start the next local group after uploads finish, regardless of the number of pending Headless jobs. Report aggregate local preparation and upload progress in the native queue. Track per-file and remote progress in the plugin.
- Group batch children in the task manager while preserving their scene history and per-file exclusion. Rotate admissions across batches, prioritize local delivery and interactive work, and leave model concurrency to Headless. Pausing drains admitted work. Cancellation keeps saved files. Retry only failed work.
- The singleton service owns one on-demand Headless SSE connection. Scope events by server and task identity, keep cursors separate from event IDs, and confirm transitions via REST. Reconcile on reconnect and about once a minute while live. Fall back automatically to periodic checks. No browser credentials, inbound ports or protocol switches are required.
- Keep extraction scheduling independent from remote reconciliation. Serialize work on each job and protect subtitle writes against edits and deletes. Task views refresh local state only. Reconcile Headless progress and delivery in the built-in service or a direct plugin operation. Reserve native queue entries for real work such as extraction, upload and scans. Preserve the manual synchronization task.
