.PHONY: install dev run test lint check benchmark
PYTHON ?= python3.12
VENV := .venv/bin/python

install:
	$(PYTHON) -m venv .venv
	$(VENV) -m pip install -r requirements.txt

dev run:
	bash start.sh

test:
	$(VENV) -m pytest -v

lint:
	python3 -m compileall -q backend evaluation tests
	find frontend/src -name '*.js' -print0 | xargs -0 -n 1 node --check

check: lint test

benchmark:
	PYTHONPATH=. $(VENV) evaluation/benchmark_traffic.py
