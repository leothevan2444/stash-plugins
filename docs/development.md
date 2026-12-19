# Local development guide

## Setup and startup

Install Python 3.10+ with venv and pip, Node.js 24, Go 1.24.4+, Make, Git, Docker Engine, and Docker Compose v2.20+. Your session must have access to the Docker daemon. Validation and packaging do not require Docker or the zip/unzip commands.

Run these commands from the repository root:

```bash
make setup
make dev
```

`setup` installs the pinned Python dependencies into `.venv/`, runs `npm ci` for the JavaScript test tools, and creates `dev/.env` from `dev/.env.example` if it does not already exist. The first startup downloads the container images. The default Stash version is `v0.32.0`. To match your target instance, edit `STASH_IMAGE` in `dev/.env`, then run `make dev` again. Supported validation targets are `v0.31.1` and `v0.32.0`. Use separate state volumes or disposable instances when testing another version; do not reuse a newer version's database with an older image.

Open `http://127.0.0.1:9998` and complete the initial Stash setup. Select `/data` as the media path, `/root/.stash/stash-go.sqlite` as the database, `/generated` for generated files, `/cache` for cache, and `/blobs` for binary data. Configuration is stored in `/root/.stash/config.yml`. Place a small set of test media in `.local/media/` on the host; both containers have write access to this directory. The two instances store their state separately in `.local/dev/` and `.local/accept/` and share the test media.

Stash containers use the official image's default user and configuration path. Their state may be owned by root on the host. The source HTTP server and browser test containers run with your current UID/GID through `make`. All published ports bind only to `127.0.0.1`.

Each instance follows the [official Docker directory layout](https://docs.stashapp.cc/installation/docker/#docker-compose):

| Host path within `.local/<instance>/` | Container path | Contents |
| --- | --- | --- |
| `config/` | `/root/.stash` | Configuration, database, plugins, scrapers and plugin data |
| `metadata/` | `/metadata` | Metadata files |
| `blobs/` | `/blobs` | Covers and other binary data |
| `generated/` | `/generated` | Screenshots, previews, sprites and transcodes |
| `cache/` | `/cache` | Rebuildable cache |

The shared `.local/media/` directory mounts at `/data` with read and write access. Changes to files, including subtitle additions and deletions, affect both instances. Each instance maintains its own library index. Preserve the state directories when recreating containers. Plugin data remains separate from installed package files and is not removed by package updates.

## Adding plugins and testing changes

```text
plugins/
  example/
    example.yml
    main.js
    style.css
    README.md
tests/
scripts/
dev/
.local/       # Local state and media; excluded from Git
_site/        # Build output; excluded from Git
```

Each plugin has its own directory and a `.yml` entry file with the same ID. IDs may contain letters, digits, underscores, and hyphens. The entire directory is included in the ZIP, so keep tests, dependency caches, credentials, and development files elsewhere. No public example plugin is included; create this minimal UI plugin when needed:

```yaml
name: Example
description: Local development example
version: "0.1.0"
ui:
  javascript:
    - main.js
```

Create `main.js` in the same directory, for example with `console.info("Example loaded");`. Referenced files must exist, and paths are relative to the plugin configuration. `name` and `version` must be non-empty strings; quote numeric version values. Package dependencies use Stash's `# requires: helper, other` comment format and must come from the same source.

The development instance mounts the repository's `plugins/` directory at `/root/.stash/plugins/local/`, so source changes are immediately visible. This mount is read-only. Plugins must store runtime data in a writable configuration directory rather than their source directory.

After each change:

1. Run `make check` to validate metadata, UI file references, and JS/Python syntax.
2. Run `make update-dev` to build the backend and reload the source-mounted development plugins. Alternatively, click **Reload Plugins** under **Settings → Plugins** after building.
3. Refresh the browser for UI plugins, run task plugins from the Tasks page, or trigger the relevant operation for hook plugins.
4. Check the browser console and `make logs` for errors.

`check` provides basic validation and does not replace testing in Stash. It does not validate the full Stash configuration schema, CSS syntax, external dependencies, or script runtime compatibility. The official base image does not include a Python runtime. External Python task plugins require an extended image with their runtime dependencies installed; the host's `.venv/` is only for development tools.

## Metadata Translator backend

Metadata Translator uses a Go Raw Plugin backend. `make build-backend` cross-compiles static Linux amd64/arm64 binaries into the ignored `plugins/metadata-translator/bin/` directory. Source is in `backend/metadata-translator/`. `make dev`, `make test`, and `make build` build these binaries automatically. Stash itself does not need Go installed.

Both local instances keep Metadata Translator data in their own configuration volumes under `config/plugin-data/metadata-translator/` (container path `/root/.stash/plugin-data/metadata-translator/`). Credentials and translated text are never packaged. Tests use synthetic local Stash/model services; they do not configure a live provider or send actual library metadata. The isolated integration test uses a non-root custom configuration path to verify that the backend automatically follows the directory supplied by Stash. It downloads the pinned Stash image when missing, so it can run on a clean runner before browser tests or local service startup. Docker command failures retain their original error output; container logs are collected only after a successful start. The Raw Plugin runtime test also covers a configuration path containing spaces and URI-special characters.

## Packaging and installation testing

```bash
make check test build
make accept
```

`build` recreates `_site/main/`, generating `index.yml` and a ZIP for each plugin. An empty repository still produces a valid `[]` index. Each ZIP contains the plugin configuration and source files directly at its root.

Versions use the format `<configured version>-<latest plugin commit short hash>`. If a plugin has uncommitted or untracked files, the version gets a `-local.<package content hash>` suffix so installation tests can distinguish changes. Commit plugin files before publishing; do not commit build output. After changing plugin source, run `make serve` or `make accept` again to rebuild the packages.

Use these addresses for testing:

| Purpose | Address |
| --- | --- |
| Open the development instance in a browser | `http://127.0.0.1:9998` |
| Open the installation test instance in a browser | `http://127.0.0.1:9996` |
| View the local index in a browser | `http://127.0.0.1:9997/main/index.yml` |
| Add a plugin source in the installation test instance | `http://source:8080/main/index.yml` |

Open the installation test instance, complete its initial setup, and add the source URL from the last row. The **Stash server** fetches the index and downloads packages, so it must use `source:8080` on the Compose network. Inside a container, `127.0.0.1` refers to that container itself. The hostname `source` is not available to the host browser.

The installation test instance has no source mount, allowing it to test actual ZIP installation. After the first installation, change the plugin and run `make update-accept` to rebuild packages, start the required services, install changed packages through Stash's native queue, and reload plugins. `make accept` alone builds and starts services without installing updates. Cover installation, settings, core functionality, upgrades, and removal. For UI plugins, also check repeated loading, page navigation, and narrow screens. For task and hook plugins, check invalid input and repeated execution. Until a plugin is added, only the empty index and service connectivity can be tested.

### Updating local plugins

```bash
make update-dev       # Check/build, start development Stash, reload mounted plugin source
make update-accept    # Build/start, update installed local-source ZIPs, reload acceptance plugins
make update-local     # Update development and acceptance sequentially
```

These commands discover the published ports through Compose, so changes to `DEV_PORT` or `ACCEPT_PORT` are respected. They print the instance address, plugin versions and enabled/disabled states, wait for native package jobs with a bounded timeout, and verify the result. Refresh browser tabs afterward to load updated UI scripts and styles; the commands do not remotely refresh browsers.

The acceptance updater changes only repository plugins already installed from `http://source:8080/main/index.yml`. Packages already at the built index version are not downloaded again. Missing packages are reported and skipped; perform their initial installation through Stash. A repository plugin installed from another source is rejected before package updates rather than silently switching its source. Other plugins are left alone. Existing enablement is preserved, including disabled plugins. No translation, provider-test or cache-cleanup operation is invoked, and plugin data remains outside package directories.

The implementation is `scripts/update_local_plugins.py`; its acceptance job wait defaults to 120 seconds. Failures exit nonzero with an actionable message. If an installation job fails or times out, inspect the native task queue before retrying; the command does not claim to roll back a partially completed native package update. The three Make targets are the normal entry points because they perform prerequisite builds and service startup.

## Commands and local data

| Command | Purpose |
| --- | --- |
| `make setup` | Create the development tooling environment and local configuration |
| `make dev` | Start the instance with plugin source mounted |
| `make update-dev` | Check/build and reload source-mounted development plugins |
| `make update-accept` | Build and update installed local-source packages in acceptance |
| `make update-local` | Update both local instances sequentially, preserving enabled states |
| `make logs` | Follow development logs; press Ctrl+C to stop viewing |
| `make check` | Validate configuration, file references, and script syntax |
| `make test` | Run packaging and plugin unit tests |
| `make test-ui-smoke` | Start the development instance and run four core browser smoke tests |
| `make test-ui` | Start the development instance and run complete browser regressions in the pinned Playwright image |
| `make test-integration` | Verify the native queue and restart recovery in a disposable Stash with synthetic metadata |
| `make build-backend` | Cross-compile the Metadata Translator Raw Plugin for Linux amd64/arm64 |
| `make build` | Recreate `_site/main/` |
| `make serve` | Rebuild and start the local source HTTP service |
| `make accept` | Rebuild the source and start the separate installation test instance |
| `make down` | Stop this project's containers and network, preserving local data |

To change ports, edit `DEV_PORT`, `ACCEPT_PORT`, or `SOURCE_PORT` in `dev/.env`, then rerun the startup command. Update the host addresses in the table accordingly. The source URL used inside the container stays the same.

`make dev` and `make accept` print the instance's role, data locations, health status, and actual browser address after startup. `make accept` also prints the plugin source addresses. `make down` lists the services being stopped and confirms which local data is retained.

To reset an instance, run `make down`, verify the path, and manually delete `.local/dev/` or `.local/accept/` before starting it again. The commands do not automatically delete databases or test media. Git ignores `.venv/`, `.local/`, `_site/`, and `dev/.env`.

## CI and publishing

Pull requests and pushes to `main` run **Check plugins**: metadata/syntax validation, unit and packaging tests, package builds, Compose validation and `git diff --check`. They do not run the complete browser suite or the disposable real-Stash integration suite. Browser-related changes also run `make test-ui-smoke`, which selects four `@smoke` tests covering JAV card interaction, scene details, translation display and the native settings manager. The translation smoke case also removes `useSyncExternalStore` from the plugin’s React context to exercise the React 17 subscription path without starting another Stash version. Plugin documentation-only changes skip browser tests. Manual Check runs include the smoke suite. New pushes cancel obsolete Check runs for the same branch or pull request.

After a push to `main`, a successful Check job uploads the `_site/` package built by that run. Its dependent deployment job publishes the same artifact to GitHub Pages, without a second checkout or rebuild. Failed or canceled checks leave the published source unchanged. Pull requests and manually triggered Check runs do not deploy. The automatic path does not run the full browser or real-Stash integration suites.

For larger changes or important releases, open **Actions → Validate release and deploy → Run workflow**:

1. Select the branch or tag to validate. Leave **publish** unchecked for a validation-only run.
2. The workflow runs basic checks/builds, the disposable real-Stash integration suite, and the complete browser regression suite.
3. To publish, select `main` and check **publish**. The workflow validates that exact checkout again and uploads the generated `_site/` only after all checks pass. The dependent deployment job publishes that same artifact to GitHub Pages.

Manual publishing from another branch is rejected. Full-validation runs are serialized; a normal Check run cannot cancel a full-validation run. Automatic and manual deployment jobs share the `github-pages` concurrency group, so they cannot deploy simultaneously. A failed or canceled validation cannot publish a package. Full validation remains available locally through `make check test build test-integration test-ui`; run focused tests during development and full validation before an important release. Routine pushes publish automatically after lightweight checks and any applicable smoke tests, so no manual release step is required for ordinary updates.

CI uses a fixed Ubuntu runner version and dependency caches, with the same Go build-cache path used by the Makefile and backend builder. Browser tests keep one worker and no retries. With `CI` set, the suite stops after three failures or ten minutes; smoke steps have an additional five-minute cap. Local browser runs retain unrestricted suite length. These limits bound repeated failures rather than hiding them.

Browser tests accept Stash v0.31.1 and v0.32.0 and use synthetic scene responses with placeholder covers. Run the complete suite against each separate target instance before expanding the documented support range. The routine smoke job and default manual-release workflow still use the pinned v0.32.0 image; permitting both versions in test setup does not add a second automatic CI matrix. They do not edit existing scene metadata or send actual library content to a provider. An uninitialized development instance is initialized with the standard local paths, and required enabled plugins are checked after registry reload. Synthetic configuration responses mark native Release Notes as read so first-run dialogs do not intercept plugin interactions; the persisted host setting is left unchanged. Screenshots, traces, and reports are written under `.local/`; failed CI runs upload available browser results for seven days. On Linux, the browser targets use a pinned Playwright Docker image and host networking. To run against a started installation test instance, pass `STASH_TEST_URL=http://127.0.0.1:9996` to `npm run test:ui` in the same browser environment; add `-- --grep @smoke` for the smoke subset.

The original `./build_site.sh` entry point is retained. Its default output is `_site/main/`, and it also accepts an explicit output directory under `_site`. It uses `.venv/bin/python` by default. CI or other environments can set `PYTHON`, but must install `requirements-dev.txt` first.

Starting or stopping local services and editing CI files do not push commits or deploy online services. A repository administrator must first select **GitHub Actions** under **Settings → Pages**.

## Troubleshooting

- `permission denied ... docker.sock`: the current session cannot access the Docker daemon. Ask your system administrator to configure Docker access, or use an environment with authorized access.
- Missing `.venv/bin/python` or `yaml`: run `make setup`. If the venv module is unavailable, install the appropriate Python venv package for your system first.
- Port already in use: change the corresponding port in `dev/.env`, then restart the service.
- Docker Hub returns `toomanyrequests`: sign in to Docker Hub, or pull the same version through a public cache and add the local tag. For example, run `docker pull mirror.gcr.io/stashapp/stash:v0.32.0`, then `docker tag mirror.gcr.io/stashapp/stash:v0.32.0 stashapp/stash:v0.32.0`. For the Python image, use `mirror.gcr.io/library/python:3.12.8-alpine` with the corresponding local tag.
- Plugin does not appear: check that its path is `plugins/<id>/<id>.yml`, run `make check`, then click Reload Plugins and inspect the logs.
- Browser still shows the old UI: click Reload Plugins, force-refresh the browser, and inspect the console.
- Plugin source cannot be reached: use `http://source:8080/main/index.yml` in the installation test instance. Run `make serve` and inspect the source logs with `docker compose --env-file dev/.env -f dev/compose.yml --profile acceptance logs source`.

References: [Stash plugin documentation](https://docs.stashapp.cc/in-app-manual/plugins/) and [Docker installation documentation](https://docs.stashapp.cc/installation/docker/).

## Subtitle integration

`make build-backend` produces both plugins' Linux amd64 and arm64 binaries. Run `make test-whisperjav` with host FFmpeg and Docker on Linux. For each compatibility target, run the following after `make build`.

```sh
.venv/bin/python tests/whisperjav_acceptance.py --image stashapp/stash:v0.31.1
.venv/bin/python tests/whisperjav_acceptance.py --image stashapp/stash:v0.32.0
```

The harness creates a disposable Stash, synthetic video and mock Headless server. It installs the built ZIP through Stash and exercises extraction, automatic startup on scene creation, concurrent recovery after restart, conflict handling, cache reuse, targeted scanning and native caption retrieval. Browser tests stub plugin operations. Neither test needs a live translation provider.

For manual checks use dedicated synthetic media in `.local/dev/subtitles` or `.local/accept/subtitles` mounted at `/subtitle-test` in the corresponding container. Add that path to its library and scan it when needed. You can also use existing test videos in the shared writable `/data` mount. See the [companion guide](../plugins/whisperjav-headless-companion/README.md) for automatic background sync and manual controls.
