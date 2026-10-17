# Host controller source ownership

Host builds use the `host-source-v3` lane. This profile materializes the complete host-app and host-setup-shared packages, shared type sources/schemas, every workspace package manifest, root build inputs, scripts, patches and both platform icons. The Windows GCP signing script remains an explicit desktop-package input. Guest desktop source and unrelated application packages are excluded. External baseline, factory and restore inputs still require their existing pinned admission.

The lane version isolates this change from every legacy and dependencies-v2 source index, dependency receipt and uncertain output. Pending successful installs still withhold dependencies.json until full capacity admission; source, package-manager and signing checks remain unchanged. Host intermediate retirement recognizes all three lane versions and still requires a successful sealed release before removing generated output. Operator checkouts keep their existing profile.
