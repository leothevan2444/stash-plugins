# Agent guide

## Start here

This repository publishes independent third-party Stash plugins. Read this file before changing code, then follow the scoped guides in [plugins/AGENTS.md](plugins/AGENTS.md) and [backend/metadata-translator/AGENTS.md](backend/metadata-translator/AGENTS.md) when working in those directories.

1. Inspect `git status --short`, the relevant manifest, implementation and tests. Preserve unrelated edits and user-supplied drafts, including untracked files.
2. Read [design decisions](docs/design-decisions.md). It records user-approved product and engineering choices from project discussions, including their rationale; they cannot all be inferred from current code.
3. Use the reading map below. Current code and executable configuration establish implemented behavior; a proposal does not. When they conflict with an adopted decision, explain the discrepancy rather than silently changing the product contract.
4. Verify installed versions and runtime state when a task concerns a running instance. A repository version or an old conversation does not establish what is deployed.

Communicate with the user in Chinese. Write new repository documentation, code comments, identifiers and commit messages in English. User-facing plugin text supports English and Chinese through the Stash interface locale; preserve user-provided content as supplied.

## Repository map

| Path | Responsibility |
| --- | --- |
| `plugins/jav-enhancer/` | UI-only scene identity, cards and detail presentation. |
| `plugins/metadata-translator/` | Translation display, actions, settings, synchronization and Raw Plugin launcher. |
| `plugins/moji-companion/` | UI-only Stash performer subscription, check status and navigation integration with Moji. |
| `backend/metadata-translator/` | Go provider integration, persistent translations, logical jobs and bounded native workers. |
| `plugins/whisperjav-headless-companion/` | Scene subtitle actions, tasks, settings and Raw Plugin launcher. |
| `backend/whisperjav-headless-companion/` | Audio extraction, Headless requests, sidecars, recovery and Stash-only timer. |
| `scripts/plugins.py` | Manifest validation, package generation and version/checksum handling. |
| `scripts/build_metadata_translator.py` | Static Linux amd64/arm64 backend builds. |
| `scripts/update_local_plugins.py` | Native reload/update of local development and acceptance instances. |
| `tests/` | Node unit tests, Python package/runtime tests and isolated integration harness. |
| `tests/browser/` | Playwright tests against real Stash UI with synthetic library/provider responses. |
| `dev/` | Compose services and example environment; local configuration is `dev/.env`. |
| `.github/workflows/` | Lightweight automatic checks/deployment and explicit full release validation. |
| `.local/`, `_site/`, plugin `bin/` | Ignored runtime state, generated packages and compiled binaries. |

Each published plugin has `plugins/<id>/<id>.yml`. The manifest orders directly served JavaScript/CSS modules; there is no frontend bundle build. The entire plugin directory is packaged. Keep tests, local tools and runtime state outside it. Plugin IDs and public operation names are integration contracts, not incidental labels.

## Reading map

| Work | Read first |
| --- | --- |
| Setup, local instances, packages or release | [README](README.md), [development guide](docs/development.md), `Makefile`, relevant scripts/workflows. |
| Product or interaction changes | [design decisions](docs/design-decisions.md), plugin README, relevant scoped guide and browser tests. |
| Translator lifecycle/provider/storage | [Translator design](docs/metadata-translator-design.md), [backend guide](backend/metadata-translator/AGENTS.md), focused Go tests. |
| Host compatibility or themes | [compatibility record and proposal](docs/plugin-compatibility.md), plugin README, host component shapes on the requested versions. |
| A new plugin | Agree on its scope and data owner; inspect adopted cross-project decisions and existing plugin patterns. Draft integration contracts are not completed plugins. |

## Development workflow

Run commands from the repository root. Tool versions are documented in `docs/development.md` and pinned where applicable by workflows, lockfiles and `Makefile`.

```bash
make setup             # Install tooling and create dev/.env if missing
make dev               # Development Stash: default http://127.0.0.1:9998
make accept            # ZIP-installation Stash: default http://127.0.0.1:9996
make update-dev        # Build and reload mounted source
make update-accept     # Build and update installed local-source packages
make update-local      # Update both sequentially, preserving enablement
```

After completing and validating code changes, run `make update-local` by default to refresh both persistent local instances unless the user asks to skip it. Verify the affected plugins on both instances and report any failures or skips. The updater skips missing packages. For a newly developed plugin, install its ZIP from the local source through Stash on acceptance and verify the installed version. Preserve existing enablement and package sources. Documentation-only changes do not require a refresh. This standing authorization covers the local development and acceptance instances only.

Development mounts `plugins/` read-only. Acceptance installs ZIPs without a source mount. They have independent state in `.local/dev/` and `.local/accept/` and share writable test media from `.local/media/` at `/data`. Read `dev/.env`/Compose for actual ports; do not assume defaults are current.

The host browser uses `http://127.0.0.1:9997/main/index.yml`; Stash inside Compose uses `http://source:8080/main/index.yml`. Do not interchange browser and container addresses. `make accept` builds/starts services but does not install an update. Refresh the browser after a reload/update. `make down` preserves local data; deleting state is a separate destructive action, not routine cleanup.

## Validation proportional to the change

| Change | Appropriate checks |
| --- | --- |
| Documentation only | Inspect paths, commands and consistency; `git diff --check`. No browser/full integration run solely for prose. |
| JS/Python/manifest/package work | `make check`; focused unit/package tests. `make check test build` is the full basic check/build path. |
| Go backend behavior | Focused Go tests, then `make test`/`make build` as relevant; race/vet for concurrency or lifecycle changes. |
| UI behavior | Relevant browser cases and `make test-ui-smoke`; full `make test-ui` for broad interaction changes or compatibility/release claims. |
| Native queue/provider/persistence | `make test-integration`; use the harness's `--image` option for each required Stash target. |

Useful focused commands:

```bash
npm run test:unit
.venv/bin/python -m unittest discover -s tests -v
(
  cd backend/metadata-translator
  GOCACHE=/tmp/metadata-translator-go-cache go test ./...
  GOCACHE=/tmp/metadata-translator-go-cache go test -race ./...
  GOCACHE=/tmp/metadata-translator-go-cache go vet ./...
)
```

The standalone Python runtime tests need built backend binaries; `make test` builds them first. Go/Python tests may start localhost synthetic HTTP services. A sandbox denial is not a product regression; use the permitted execution path and retain the actual failure evidence.

Supported compatibility validation targets are Stash **v0.31.1 and v0.32.0**. Use separate state volumes/disposable instances across versions; do not downgrade a shared database. Browser setup can initialize a server and reload plugins: never point `STASH_TEST_URL` at production. For example, isolated backend checks accept:

```bash
.venv/bin/python tests/metadata_translator_acceptance.py --image stashapp/stash:v0.31.1
.venv/bin/python tests/metadata_translator_acceptance.py --image stashapp/stash:v0.32.0
```

Keep routine CI small. Do not add full-browser matrices, blanket retries or live providers to every push. Historical pass counts are evidence for a particular revision, not proof that current changes or all themes/platforms work. Record what was actually run and any missing coverage.

## Runtime safety and diagnosis

- Distinguish disposable test containers, local development/acceptance and the user's real instance. Discover actual container/mount/endpoint/version information; do not hardcode a previous session's production address, scene ID or host path into tooling.
- A request to diagnose a failure authorizes investigation, not provider replay, media scans, configuration changes, cache deletion or production deployment. Read persisted history first; explain and obtain authorization before sending real library content to an external provider unless already authorized for that action.
- Translator operations named like reads can call `Kick` and dispatch pending work. In particular, inspect `settings.get`, `jobs.list`, `jobs.get` and lookups before using them for a read-only investigation. Where suitable, use SQLite URI `mode=ro` with `PRAGMA query_only=ON` on the correct instance.
- Do not print keys, authorization headers, raw configuration, provider payloads or whole media records into logs/reports. Report the necessary identifiers and sanitized diagnostics. Stored field-attempt counts do not prove provider request counts, billing, or an exact historical model response.
- Do not commit `.local/`, `dev/.env`, `.venv/`, `_site/`, binaries, media, databases, credentials or test reports. Do not stage unrelated untracked drafts.

## Delivery and continuity

When asked to discuss/design, provide concrete behavior, contracts and tradeoffs before broad implementation. Once the user says to execute an agreed design, implement and validate it without repeating settled permission questions. Resolve routine reversible choices independently; surface material scope changes.

Update the relevant README/design/decision record when behavior changes. Change manifest version and changelog for release changes; documentation-only guidance does not require a plugin version bump. Avoid duplicated historical terminology (`stash-localizer`, `jav-scene-cards`) in new runtime code; historical rename notes may remain useful.

Before a requested commit, inspect staged paths/diff and relevant validation, preserve unrelated work and verify status afterward. Report commit hash, residual changes and push status. Commit, push, local refresh and production deployment are distinct actions; do not infer one from another.

Successful checks on a push to `main` publish their built artifact through `.github/workflows/check.yml`; PRs/manual Check runs do not deploy. `.github/workflows/deploy.yml` provides explicit full release validation with optional publishing. Failed/cancelled checks leave Pages unchanged. A Git commit alone does not establish that another Stash instance can install it.

At handoff, state implemented changes, tests and their scope, remaining proposals/issues, and which instances/packages were actually updated. Keep this guide and scoped guides current when changing the corresponding architecture or commands.
