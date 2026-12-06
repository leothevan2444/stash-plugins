# Stash Plugins

A third-party Stash plugin source created from [stashapp/plugins-repo-template](https://github.com/stashapp/plugins-repo-template).

Plugin source URL (available after GitHub Pages is enabled and deployment succeeds):

```text
https://leothevan2444.github.io/stash-plugins/main/index.yml
```

Add this URL in **Settings → Plugins → Available Plugins** in Stash. This repository currently has no plugins, so the index is an empty list.

## Local development

Requirements: Python 3.10+ with venv/pip, Node.js 24, Make, Git, Docker Engine, and Docker Compose v2.20+.

```bash
make setup
make dev
```

Open `http://127.0.0.1:9998` in your browser and complete the initial setup for the development instance.

```bash
make check test build  # Validate metadata, script syntax, and packaging
make accept            # Start the separate installation test instance
make down              # Stop this project's services and preserve local data
```

Place each plugin at `plugins/<id>/<id>.yml`. After editing its source, click **Reload Plugins** in Stash. For UI plugins, also refresh the browser.

See the [local development guide](docs/development.md) for detailed steps, directory conventions, service addresses, and troubleshooting.

## Publishing

In the GitHub repository, set **Settings → Pages → Source** to **GitHub Actions**. Pushing plugin or build changes to `main` triggers validation and publishes `_site/`. You can also run the Deploy workflow manually.

Default license: [AGPL-3.0](LICENCE).
