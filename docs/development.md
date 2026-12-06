# Local development guide

## Setup and startup

Install Python 3.10+ with venv and pip, Node.js 24, Make, Git, Docker Engine, and Docker Compose v2.20+. Your session must have access to the Docker daemon. Validation and packaging do not require Docker or the zip/unzip commands.

Run these commands from the repository root:

```bash
make setup
make dev
```

`setup` installs the pinned Python dependencies into `.venv/`, runs `npm ci` for the JavaScript test tools, and creates `dev/.env` from `dev/.env.example` if it does not already exist. The first startup downloads the container images. The default Stash version is `v0.32.0`. To match your target instance, edit `STASH_IMAGE` in `dev/.env`, then run `make dev` again. Check each plugin's supported Stash version before changing the image.

Open `http://127.0.0.1:9998` and complete the initial Stash setup. Select `/data` as the media path and use the default paths under `/config` for configuration, the database, and generated files. Place a small set of test media in `.local/media/` on the host; this directory is mounted read-only in the containers. The two instances store their state separately in `.local/dev/` and `.local/accept/` and share the test media.

When started through `make`, containers run with your current UID/GID to avoid creating development files owned by root. If you invoke Compose directly, set `LOCAL_UID` and `LOCAL_GID` yourself; otherwise, they default to `1000:1000`. All published ports bind only to `127.0.0.1`.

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

The development instance mounts the repository's `plugins/` directory at `/config/plugins/local/`, so source changes are immediately visible. This mount is read-only. Plugins must store runtime data in a writable configuration directory rather than their source directory.

After each change:

1. Run `make check` to validate metadata, UI file references, and JS/Python syntax.
2. Click **Reload Plugins** under **Settings → Plugins** in the development Stash instance.
3. Refresh the browser for UI plugins, run task plugins from the Tasks page, or trigger the relevant operation for hook plugins.
4. Check the browser console and `make logs` for errors.

`check` provides basic validation and does not replace testing in Stash. It does not validate the full Stash configuration schema, CSS syntax, external dependencies, or script runtime compatibility. The official base image does not include a Python runtime. External Python task plugins require an extended image with their runtime dependencies installed; the host's `.venv/` is only for development tools.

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

The installation test instance has no source mount, allowing it to test actual ZIP installation. After the first installation, change the plugin and run `make accept` again. Refresh the plugin source in the test instance, update the plugin, and verify its behavior. Cover installation, settings, core functionality, upgrades, and removal. For UI plugins, also check repeated loading, page navigation, and narrow screens. For task and hook plugins, check invalid input and repeated execution. Until a plugin is added, only the empty index and service connectivity can be tested.

## Commands and local data

| Command | Purpose |
| --- | --- |
| `make setup` | Create the development tooling environment and local configuration |
| `make dev` | Start the instance with plugin source mounted |
| `make logs` | Follow development logs; press Ctrl+C to stop viewing |
| `make check` | Validate configuration, file references, and script syntax |
| `make test` | Run packaging and plugin unit tests |
| `make test-ui` | Start the development instance and run browser regressions in the pinned Playwright image |
| `make build` | Recreate `_site/main/` |
| `make serve` | Rebuild and start the local source HTTP service |
| `make accept` | Rebuild the source and start the separate installation test instance |
| `make down` | Stop this project's containers and network, preserving local data |

To change ports, edit `DEV_PORT`, `ACCEPT_PORT`, or `SOURCE_PORT` in `dev/.env`, then rerun the startup command. Update the host addresses in the table accordingly. The source URL used inside the container stays the same.

`make dev` and `make accept` print the instance's role, data locations, health status, and actual browser address after startup. `make accept` also prints the plugin source addresses. `make down` lists the services being stopped and confirms which local data is retained.

To reset an instance, run `make down`, verify the path, and manually delete `.local/dev/` or `.local/accept/` before starting it again. The commands do not automatically delete databases or test media. Git ignores `.venv/`, `.local/`, `_site/`, and `dev/.env`.

## CI and publishing

Pull requests and commits to `main` run the same `make check test build` commands used locally, validate the Compose configuration, and run `make test-ui`. The deployment workflow runs the configuration, unit, and build checks before publishing `_site/` to GitHub Pages. Changes to plugins, build scripts, tests, dependencies, or the deployment workflow trigger deployment. Documentation-only changes run validation without deployment.

Browser tests require Stash v0.32.0 and use synthetic scene responses with placeholder covers. They do not edit existing scene metadata. An uninitialized development instance is initialized with the standard local paths for CI, and the plugin registry is reloaded before testing. Screenshots, traces, and reports are written under `.local/`; CI uploads the browser results as an artifact. On Linux, `make test-ui` uses a pinned Playwright Docker image and host networking. To run against a started installation test instance, pass `STASH_TEST_URL=http://127.0.0.1:9996` to `npm run test:ui` in the same browser environment.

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
