.DEFAULT_GOAL := help
PYTHON ?= python3
VENV_PYTHON := .venv/bin/python
COMPOSE := docker compose --env-file dev/.env -f dev/compose.yml
export LOCAL_UID := $(shell id -u)
export LOCAL_GID := $(shell id -g)

.PHONY: help setup prepare dev accept logs down check test build serve
help:
	@echo 'setup   Install local tooling'
	@echo 'dev     Start source-mounted Stash at http://127.0.0.1:9998'
	@echo 'accept  Start installation-test Stash at http://127.0.0.1:9996'
	@echo 'logs    Follow development Stash logs'
	@echo 'down    Stop all local services, preserving data'
	@echo 'check   Validate plugin metadata, paths and syntax'
	@echo 'test    Test packaging and validation'
	@echo 'build   Build _site/main/index.yml and plugin ZIPs'
	@echo 'serve   Build and serve http://127.0.0.1:9997/main/index.yml'

setup:
	$(PYTHON) -m venv .venv
	$(VENV_PYTHON) -m pip install -r requirements-dev.txt
	@test -f dev/.env || cp dev/.env.example dev/.env

prepare:
	@test -f dev/.env || cp dev/.env.example dev/.env
	mkdir -p .local/dev/plugins .local/accept/plugins .local/media _site/main

dev: prepare
	$(COMPOSE) up -d --wait --wait-timeout 60 stash-dev

accept: serve
	$(COMPOSE) --profile acceptance up -d --wait --wait-timeout 60 stash-accept

logs: prepare
	$(COMPOSE) logs -f --tail=100 stash-dev

down: prepare
	$(COMPOSE) --profile acceptance down

check:
	$(VENV_PYTHON) scripts/plugins.py check
	bash -n build_site.sh

test:
	$(VENV_PYTHON) -m unittest discover -s tests -v

build:
	$(VENV_PYTHON) scripts/plugins.py build --output _site/main

serve: build prepare
	$(COMPOSE) --profile acceptance up -d --wait --wait-timeout 60 source
