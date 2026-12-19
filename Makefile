.DEFAULT_GOAL := help
PYTHON ?= python3
VENV_PYTHON := .venv/bin/python
COMPOSE := docker compose --env-file dev/.env -f dev/compose.yml
export LOCAL_UID := $(shell id -u)
export LOCAL_GID := $(shell id -g)
PLAYWRIGHT_IMAGE := mcr.microsoft.com/playwright:v1.61.1-noble

.PHONY: help setup prepare dev accept update-dev update-accept update-local logs down check test test-ui test-ui-smoke test-integration test-whisperjav build build-backend serve
.NOTPARALLEL: update-dev update-accept update-local
help:
	@echo 'setup   Install local tooling'
	@echo 'dev     Start source-mounted Stash at http://127.0.0.1:9998'
	@echo 'accept  Start installation-test Stash at http://127.0.0.1:9996'
	@echo 'update-dev Reload source-mounted plugins after building the backend'
	@echo 'update-accept Build packages and update installed plugins from the local source'
	@echo 'update-local Update both local instances, preserving plugin enabled states'
	@echo 'logs    Follow development Stash logs'
	@echo 'down    Stop all local services, preserving data'
	@echo 'check   Validate plugin metadata, paths and syntax'
	@echo 'test    Test packaging and validation'
	@echo 'test-whisperjav Check subtitle recovery and playback with Docker and host FFmpeg'
	@echo 'test-integration Check the native Raw Plugin queue with isolated synthetic services'
	@echo 'test-ui Run complete browser regressions against the development instance'
	@echo 'test-ui-smoke Run a small browser smoke suite against the development instance'
	@echo 'build-backend Cross-compile both Raw Plugin backends for Linux amd64 and arm64'
	@echo 'build   Build _site/main/index.yml and plugin ZIPs'
	@echo 'serve   Build and serve http://127.0.0.1:9997/main/index.yml'

setup:
	$(PYTHON) -m venv .venv
	$(VENV_PYTHON) -m pip install -r requirements-dev.txt
	npm ci --ignore-scripts --no-audit --no-fund
	@test -f dev/.env || cp dev/.env.example dev/.env

prepare:
	@test -f dev/.env || cp dev/.env.example dev/.env
	for instance in dev accept; do mkdir -p .local/$$instance/subtitles .local/$$instance/config/plugins .local/$$instance/generated .local/$$instance/cache .local/$$instance/metadata .local/$$instance/blobs; done
	mkdir -p .local/media _site/main

dev: prepare build-backend
	@printf '\nStarting the development Stash instance...\n  Plugins: repository source mounted read-only\n  State:   .local/dev/\n  Config:  .local/dev/config/ -> /root/.stash\n  Media:   .local/media/ -> /data (shared, read-write)\nWaiting for the health check (up to 60 seconds)...\n'
	@$(COMPOSE) up -d --wait --wait-timeout 60 stash-dev
	@$(COMPOSE) ps stash-dev
	@address="$$($(COMPOSE) port stash-dev 9999)" && printf '\nDevelopment Stash is ready.\n  Open: http://%s\n  Logs: make logs\n  After editing a plugin: run make update-dev, then refresh the browser.\n' "$$address"

accept: serve
	@printf '\nStarting the installation test Stash instance...\n  Plugins: installed from ZIP packages; no source mount\n  State:   .local/accept/\n  Config:  .local/accept/config/ -> /root/.stash\n  Media:   .local/media/ -> /data (shared, read-write)\nWaiting for the health check (up to 60 seconds)...\n'
	@$(COMPOSE) --profile acceptance up -d --wait --wait-timeout 60 stash-accept
	@$(COMPOSE) --profile acceptance ps stash-accept source
	@address="$$($(COMPOSE) --profile acceptance port stash-accept 9999)" && printf '\nInstallation test Stash is ready.\n  Open: http://%s\n  Add this plugin source in Stash: http://source:8080/main/index.yml\n  Build and update installed local packages: make update-accept\n' "$$address"

update-dev: check dev
	$(VENV_PYTHON) scripts/update_local_plugins.py dev

update-accept: accept
	$(VENV_PYTHON) scripts/update_local_plugins.py accept

update-local: check dev accept
	$(VENV_PYTHON) scripts/update_local_plugins.py all

logs: prepare
	$(COMPOSE) logs -f --tail=100 stash-dev

down: prepare
	@printf '\nStopping the development Stash, installation test Stash, and local plugin source...\nContainers and the project network will be removed.\nLocal databases, settings, generated files, and test media will be preserved.\n'
	@$(COMPOSE) --profile acceptance down
	@printf '\nAll local services have stopped.\n  State retained: .local/dev/ and .local/accept/\n  Media retained: .local/media/\n  Start again: make dev / make accept\n'

check:
	$(VENV_PYTHON) scripts/plugins.py check
	bash -n build_site.sh
	sh -n plugins/metadata-translator/backend.sh
	sh -n plugins/whisperjav-headless-companion/backend.sh

test: build-backend
	cd backend/whisperjav-headless-companion && GOCACHE=/tmp/metadata-translator-go-cache go test ./...
	cd backend/metadata-translator && GOCACHE=/tmp/metadata-translator-go-cache go test ./...
	$(VENV_PYTHON) -m unittest discover -s tests -v
	npm run test:unit

test-ui test-ui-smoke: dev
	@address="$$($(COMPOSE) port stash-dev 9999)" && docker run --rm --network host --ipc host --user $(LOCAL_UID):$(LOCAL_GID) -e CI -e STASH_TEST_URL="http://$$address" -v "$(CURDIR):/work" -w /work $(PLAYWRIGHT_IMAGE) npm run test:ui -- $(if $(filter test-ui-smoke,$@),--grep @smoke,)

test-whisperjav: build
	$(VENV_PYTHON) tests/whisperjav_acceptance.py

test-integration: build-backend
	$(VENV_PYTHON) tests/metadata_translator_acceptance.py

build-backend:
	$(VENV_PYTHON) scripts/build_metadata_translator.py

build: build-backend
	$(VENV_PYTHON) scripts/plugins.py build --output _site/main

serve: build prepare
	@printf '\nStarting the local plugin source with packages from _site/main/...\nWaiting for the health check (up to 60 seconds)...\n'
	@$(COMPOSE) --profile acceptance up -d --wait --wait-timeout 60 source
	@address="$$($(COMPOSE) --profile acceptance port source 8080)" && printf '\nLocal plugin source is ready.\n  Browser index: http://%s/main/index.yml\n  Source URL inside Stash: http://source:8080/main/index.yml\n' "$$address"
