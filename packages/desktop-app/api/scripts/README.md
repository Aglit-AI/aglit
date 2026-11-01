# Desktop API runtime scripts

`setup-python-deps.js` provisions the isolated Home Assistant Python environment.
It supports `--list` and `--env home-assistant`; it does not install speech or
screen-vision models. Cartesia voice is owned by the Desktop voice services.

`extract-bundled-venvs.js` handles existing packaged Python-environment archives.
`home_assistant_provision.py` supports the local Home Assistant integration.
Runtime script copying is declared in `../../scripts/sync-runtime-scripts.js`.

Use the [Desktop development guidance](../../../../docs/agent-guidance/development-and-validation.md)
for owned profiles, local behavioral validation and native boundaries. Dependency
installation and package acceptance must preserve existing accounts and device data.
