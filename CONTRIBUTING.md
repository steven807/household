# Contributing to Household

Contributions, bug reports, and ideas are welcome! Household is a local-first, self-hosted app designed to stay simple, private, and easy to own.

## Local Development Setup

```sh
git clone https://github.com/steven807/household.git
cd household

# 1. Python backend + test/type-check tools
uv sync --extra dev

# 2. Frontend TypeScript toolchain (only needed if editing src/household/static/ui/ts/*.ts)
npm install
```

## Running Tests & Checks

Before opening a pull request, please verify:

```sh
# Backend tests (isolated tmp SQLite DBs — never touches data/)
.venv/bin/pytest -v

# Static type checks
.venv/bin/mypy src tests

# If you edited TypeScript sources under src/household/static/ui/ts/
npm run check

# Verify UI assembly
.venv/bin/python -m household.ui --check
```

## Key Project Conventions

See [AGENTS.md](AGENTS.md) for the full codebase layout and invariants. A few highlights:

- **No hardcoded member names:** Always read configured household members via `household.config` (`data/household_config.json`; `"Shared"` is built-in).
- **Zero external CDNs:** The web/mobile UI must remain 100% self-contained with no third-party runtime CDN requests.
- **Strictly read-only Gmail:** Never add send, delete, trash, or label-modifying Gmail methods (`gmail.readonly` only).
- **Keep `hh skill` in sync:** If you add or change `hh` CLI commands, update `src/household/skill.py`.
- **Never commit secrets or personal data:** Everything under `data/`, `ops/`, and `exports/` is gitignored.

## Submitting Changes

1. Fork the repository and create a branch from `main`.
2. Keep pull requests focused and include pytest coverage for new backend behavior.
3. Open a pull request describing *what* changed and *why*.
