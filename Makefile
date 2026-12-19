.PHONY: run test lint check

run:
	PORT=8020 bash start.sh

lint:
	python3 -m py_compile app/main.py app/engine.py

test:
	PYTHONPATH=. ../crowd-risk-guard/.venv/bin/pytest -v

check: lint test
