# Retired public Mac factory distribution

Host distribution now uses the app stores and official restore/bootstrap. The
public factory archive endpoint returns `410 Gone` for strictly valid historical
names, without contacting GitHub. No factory archives were found in either old
Host release repository during the October 29 migration.

`publish-customer-mac-factory.cjs --input /absolute/private/input.json --plan`
retains its read-only native qualification and archive-custody inspection.
All stage/publish modes remain rejected before side effects. The former GitHub
upload adapter has been removed. Existing qualification receipts, original VM
identities and native factory inspection helpers remain preserved; a historical
qualification is not Store installation or migration proof.

See [Host store distribution](../../docs/agent-guidance/host-store-distribution.md)
for publication flags and the live acceptance gates before repository deletion.
