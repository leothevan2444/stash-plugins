# Stash Plugins

A third-party plugin source for [Stash](https://github.com/stashapp/stash), created from [stashapp/plugins-repo-template](https://github.com/stashapp/plugins-repo-template).

## Installation

In Stash, open **Settings → Plugins → Available Plugins**, add this source, and install the desired plugin:

```text
https://leothevan2444.github.io/stash-plugins/main/index.yml
```

The source becomes available after GitHub Pages is enabled and deployment succeeds. Refresh the browser after installing or updating a UI plugin.

## Plugins

| Plugin | Features |
| --- | --- |
| [WhisperJAV Headless Companion](plugins/whisperjav-headless-companion/README.md) | Generate, translate or complete missing subtitles for individual scenes and batches. Optionally generate originals on import. Save sidecars and verify native playback. |
| [Metadata Translator](plugins/metadata-translator/README.md) | Translate scene titles, scene details and shared tags with a browser display switch, manual/batch work, on-demand translation and optional translation on import. |
| [Moji Companion](plugins/moji-companion/README.md) | Manage performer subscriptions, check for updates and open related Moji pages from Stash. |
| [JAV Enhancer](plugins/jav-enhancer/README.md) | Scene codes and performer names in grid, list, and preview wall views; prominent codes and titles on scene detail pages. |

JAV Enhancer uses existing metadata and enhances scenes with a non-empty **Studio code**. It does not scrape or modify library metadata. See the [plugin README](plugins/jav-enhancer/README.md) for layout behavior, selection controls, theme compatibility, and the rename from JAV Scene Cards.

## Stash compatibility

The supported test targets are **Stash v0.31.1 and v0.32.0**. On v0.31.1, use **Metadata Translator v0.3.1 or later**: v0.3.0 assumes a React API unavailable on that host and can prevent the Web UI from rendering.

Other Stash releases, including development builds, are not covered by this support statement. On v0.29.3 and v0.30.1, JAV Enhancer's list and preview-wall enhancements and Metadata Translator's batch actions lack the required native extension points. The React compatibility fix does not provide those missing features. See each plugin README for details.

See the [validation record and failure-isolation proposal](docs/plugin-compatibility.md) for test scope and planned safeguards.

## Local development

Requirements: Python 3.10+ with venv/pip, Node.js 24, Go 1.24.4+, Make, Git, Docker Engine, and Docker Compose v2.20+.

Run from the repository root:

```bash
make setup
make dev
```

Complete the initial Stash setup at `http://127.0.0.1:9998`. Put test media in `.local/media/` on the host and select `/data` as the media path inside Stash.

| Instance | Default browser address | Plugin loading |
| --- | --- | --- |
| Development | `http://127.0.0.1:9998` | Repository source mounted read-only; reload plugins and refresh after edits. |
| Acceptance | `http://127.0.0.1:9996` | ZIP packages installed from the local plugin source. |

The instances keep separate settings and databases and share writable test media. Start the acceptance instance with `make accept`, then add `http://source:8080/main/index.yml` in its plugin settings. After rebuilding packages, update the installed plugin in Stash and refresh the browser.

```bash
make check test build  # Validate metadata and syntax, run unit tests, and build packages
make update-local      # Reload development plugins and update installed local-source packages in acceptance
make test-ui-smoke     # Run four core browser smoke tests
make test-ui           # Run complete browser regressions in the pinned Playwright image
make accept            # Rebuild packages and start the acceptance instance and source
make logs              # Follow development Stash logs
make down              # Stop both instances and the source, preserving local data
```

Each plugin lives in `plugins/<id>/` with a matching `<id>.yml` manifest. JAV Enhancer separates shared helpers, card layouts, and scene detail presentation into feature modules; see its [code structure](plugins/jav-enhancer/README.md#code-structure).

See the [local development guide](docs/development.md) for configuration, port changes, packaging, browser tests, and troubleshooting.

Agents should start with [AGENTS.md](AGENTS.md), then read the scoped frontend/backend guides and [adopted design decisions](docs/design-decisions.md) before making changes.

## Publishing

In the GitHub repository, set **Settings → Pages → Source** to **GitHub Actions**. Pushes and pull requests run basic checks, with four browser smoke tests for relevant changes. Successful pushes to `main` automatically publish the checked `_site/` package to GitHub Pages; failed or canceled checks leave the published source unchanged. Pull requests do not deploy. Full browser and real-Stash integration tests remain available manually through **Actions → Validate release and deploy**. Leave **publish** unchecked to validate only; select `main` and check **publish** to deploy after full validation. See [the development guide](docs/development.md#ci-and-publishing) for details.

Default license: [AGPL-3.0](LICENCE).
