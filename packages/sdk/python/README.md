## @aglit-ai/sdk-python

Python client package (PyPI target).

- Generated clients land in `generated/` via `pnpm --filter @aglit-ai/sdk run generate:languages -- --langs python --run`.
- Add your `pyproject.toml`/packaging metadata here and point package data at `generated/`.
- Publish target: PyPI (e.g., `python -m build && twine upload dist/*`).

Notes:
- Specs come from `@aglit-ai/types/schema/api.openapi.yaml` and `tools-api.openapi.yaml`.
- Keep generation in the publish flow to avoid stale clients.
