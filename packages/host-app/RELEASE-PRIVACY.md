# Host installer privacy

The downloadable application is built from Desktop’s Store controller. Its compiler
admits the native host/setup closure and selected shared contracts, bundles its
registry dependencies, and emits exactly the eight files in
`scripts/deploy/customer-controller-package.schema.json`. Desktop runtime,
enterprise workspaces, accounts, environment files, source maps and device
registries are not installer inputs. Build from a clean frozen task checkout;
never copy a running application profile into release staging.

`scripts/deploy/host-release-privacy.cjs` checks the compiled files, their actual
ASAR entries, and copied public JSON/setup resources on both platforms. It rejects
email addresses, recognizable private keys/access tokens, credential URLs,
enterprise/registry resource references, private Tailscale names and absolute
developer profile paths. Failure reports only a category, never matched content.
The compiler pins this check in its source-input manifest. A failed check stops
packaging before signing or publication.

These checks supplement the exact file/source allowlist and native resource
admission. Pattern matching alone cannot identify every kind of company document
or encoded secret. Keep release inputs restricted to reviewed public product
resources, and inspect the actual packaged inventory before publication. Never
upload a repository archive, build directory, logs or generated release notes.
Commit release work with a bot's GitHub no-reply identity so new commit metadata
does not expose an operator's personal address.

The established installer identity remains `ai.aglit.desktop`, product `Aglit AI`.
Mac distribution uses DMG plus ZIP/blockmap and `latest-mac.yml`; Windows uses
NSIS and `latest.yml`. Installer reuse means retaining this identity and these
formats, while building current host code. Old installer binaries are not proof
of the current host payload. Verify upgrade behavior against an existing install
before moving a channel's latest pointer.

Fresh customer setup still requires its admitted native factory/baseline
resources. An existing-VM managed artifact is not a general customer installer.
Its private administrative enrollment remains on the original machine and must
never be included in a GitHub release. Packaging success alone does not prove a
fresh installation, update, or publication succeeded.
