# Metadata Translator backend guide

This guide supplements [the root instructions](../../AGENTS.md). Read [the design](../../docs/metadata-translator-design.md) and [adopted decisions](../../docs/design-decisions.md) before changing lifecycle, storage or provider contracts.

## Module ownership

| Files | Responsibility |
| --- | --- |
| `cmd/metadata-translator/main.go`, `types.go` | Raw Plugin process boundary, protocol types, configuration, locale/hash primitives. |
| `operations.go`, `pagination.go` | Public operation dispatch, lookups and management data. |
| `entities.go` | Typed metadata keys, tag GraphQL reads and source grouping. |
| `store.go` | SQLite initialization, settings, atomic credential writes and transactions. |
| `jobs.go` | Logical submissions, field ownership/generations, worker lease, claims, retries, cancellation. |
| `ingestion.go` | Opt-in scene and tag intake, coalesced queue wake and incremental enqueueing. |
| `library.go` | Checkpointed whole-library preview and confirmed incremental enqueueing. |
| `recovery.go` | Persisted interruption counting and bounded automatic recovery. |
| `runtime.go`, `scene_labels.go` | Read-only queue snapshots and related-scene labels. |
| `stash.go` | Authenticated native GraphQL access, source reads, native queue integration and ID-cursor paging. |
| `provider.go`, `provider_errors.go` | Chat Completions request/result contract and sanitized provider diagnostics. |
| `request_parameters.go`, `models.go`, `delete_scene.go` | Additional body parameters, explicit model discovery and scoped translation deletion. |

Keep source/tests here, outside the distributable plugin directory. `make build-backend` creates static Linux amd64/arm64 binaries under ignored `plugins/metadata-translator/bin/`; `backend.sh` selects one. End users do not need Go, Python, an extra service or a listener.

## Process and storage contracts

- Input uses Stash's `server_connection` and `{version: 1, operation, payload}`. Output is the Stash `output` envelope containing the versioned success/error response. Stdout is protocol-only; sanitized diagnostics and native progress belong on stderr. Preserve the existing progress framing.
- Resolve data from the actual `server_connection.Dir` plus `plugin-data/metadata-translator/`. `/root/.stash` is a local container convention, not the backend locator. Do not restore a manual data-directory setting, URL/key binding, old plugin ID or `PluginDir` storage.
- Settings and translation/task state live in `translations.sqlite`; the key lives in a private atomic-write `secrets.json`. Never expose keys through reads/errors, log request bodies or package runtime state. Current key storage is not tied to a provider URL; do not silently change this behavior.
- Schema 3 requires typed entity keys. Use scripts/migrate_metadata_translator.py offline for schema 2. Reject unsupported schemas at runtime. Do not rewrite schema metadata on every current-version open. Escape SQLite file URIs correctly for spaces and URI-special characters.
- SQLite uses WAL, busy timeout, foreign keys, short immediate writes and one connection. Close result sets before another DB operation or helper that queries settings. Keep network requests outside transactions.

## Jobs, cache and cancellation

Original Stash metadata is immutable to this plugin. Cache identity uses scene, field, exact UTF-8 source hash and target locale. Generations fence stale/deleted/forced work; a late response must not resurrect deleted/cancelled content or overwrite a changed source.

Logical jobs, shared field items and native worker dispatches are different identities. One scene/locale provider request can contain multiple fields, but attempts and errors belong to fields. Partial success must not resend successful fields. Do not present field attempts as exact provider-call or billing counts.

Manual scene translation refreshes configured fields even when cached, without removing old valid display text first. Ordinary batch/library submissions are incremental and share queued/running field work. Missing fields with terminal failures can receive a new generation through a new submission; queue recovery itself does not create new logical work or resurrect terminal fields.

Cancel unfinished work while keeping completed cache/history. Do not cancel an item still owned by another active logical job. In-flight requests may finish or incur provider cost, but results for cancelled/unowned items cannot be committed. Include preparing library jobs in ownership/cancellation reasoning. Test the behavior, not only the job's label.

## Bounded native scheduling

- Retain cross-scene concurrency and one global leased worker. A worker captures its configuration snapshot; its attempt limit is `snapshot.concurrency * 5`, including retries. Do not replace this with a fixed 40-scene limit or change an active worker when settings change.
- Stop starting groups after 30 seconds, wait for active requests to finish/time out and append remaining work at the back of Stash's native serial queue. The budget counts processing attempts, not guaranteed distinct scenes or HTTP requests.
- Heartbeat and native description token fence ownership and recycled Stash job IDs. The native queue shows useful scene/code/title progress through the UI, but the token remains part of reliable backend ownership.
- Native `FINISHED` does not prove the Raw Plugin completed normally. A terminal native job with a surviving matching lease can require recovery. Persist and fence interruption counts across processes/browsers; at most three automatic recoveries follow consecutive interruptions. A healthy worker clears the streak; explicit Resume translation queue can reset a pause.
- Recovery is event/invocation-driven, not a daemon/startup hook or recurring polling loop. A browserless restart still needs a later invocation. Respect native cancellation and preserve terminal history.

Whole-library completion requires preview and explicit confirmation before creating new provider work. Capture language/fields and an upper scene ID; use numeric keyset paging, not a moving offset scan. Preparation processes 200-ID pages, at most five steps per worker within its time budget, with persistent checkpoints and a ten-minute ready-preview lifetime. Recheck source/cache while enqueueing. Preview is not an atomic media snapshot: later additions are excluded and deletions are tolerated. Recheck cancellation/expiry after network reads before committing a checkpoint; do not hold all library metadata in memory or one long transaction.

## Model result contract

The model, not local name/identifier/language heuristics, chooses the outcome. Input remains `{"target_language":"zh-Hans","fields":{"title":"..."}}`; system instructions define the output and additional user requirements cannot replace that schema.

| `result` | Validation and handling |
| --- | --- |
| `translated` | Require non-empty `text`; retain existing translation-integrity checks. |
| `already_target_language` | Require a compatible natural-language locale; `und`, `mul` and `zxx` are not a valid claim that the source is already the target language. Use exact source. |
| `preserve_original` | Accept unknown or cross-language detection. Use exact source, not a model echo. Do not run `SameLanguage` to reject it. |

Both non-translation outcomes use the existing successful `unchanged` marker; their separate classification is not persisted. Keep existing caches valid. Missing/unknown/malformed outcomes, legacy boolean-only output, truncation and refusals remain errors rather than implicit preservation. Invalid language detection may become `und` without discarding an otherwise valid translation. Mixed descriptions should be translated with names retained, not wholly preserved; this is a model instruction, not a new local classifier.

Connection tests and workers share the request/result builder. Merge validated user parameters into the top-level JSON body while protecting core fields such as model/messages/stream and unsupported transport/tool wrappers. Keep JSON numeric precision. Do not auto-inject provider-specific thinking/reasoning settings. Model-list discovery is explicit, separate from translation and independent of the current model value. Sanitize provider errors; do not return raw upstream bodies, keys or arbitrary parameter values.

## Verification and investigation

Use focused Go tests for changed behavior; cover source changes, shared work, partial retries, cancellation, crash recovery, restart/checkpoints and unchanged cache reuse when those paths are affected. Provider tests use local synthetic HTTP services, not a real key or user media. Update Python Raw Plugin/integration response fixtures when the model contract changes, not only the Go helper.

Use `GOCACHE=/tmp/metadata-translator-go-cache`; run race tests/vet for lifecycle/concurrency changes. The tracked integration harness accepts `--image stashapp/stash:v0.31.1` and `--image stashapp/stash:v0.32.0`. Raw runtime tests cover custom configuration locations, including URI-special characters. Arm64 cross-compilation is not an arm64 runtime test.

For production diagnosis, do not instantiate `App` or call seemingly read-only operations without inspecting side effects: open may upgrade storage, and lookups/settings/job reads may invoke `Kick`. Prefer scoped SQLite `mode=ro`/`query_only` inspection when appropriate. Preserve evidence and distinguish a confirmed stored error from an inferred model intention; original provider responses are not retained by default.
