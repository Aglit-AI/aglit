## Source code and licenses

Aglit is open core. The source is at [github.com/Aglit-AI/monorepo](https://github.com/Aglit-AI/monorepo).

- **Core:** everything not listed below is licensed under [AGPL-3.0-only](https://github.com/Aglit-AI/monorepo/blob/master/LICENSE).
- **Client tools and libraries:** `packages/cli`, `packages/sdk`, `packages/types`, `packages/crypto` and `packages/public-api-client` are licensed under [Apache-2.0](https://github.com/Aglit-AI/monorepo/blob/master/packages/cli/LICENSE).
- **Team features:** `ee/` (seats, invites, team management and roles) uses the commercial [Aglit Enterprise License](https://github.com/Aglit-AI/monorepo/blob/master/ee/LICENSE). Its source is published so you can read and audit it, but it is not open source.

One person on up to five devices is free, including self-hosted. A second person starts a 30-day team trial, then each person needs a seat. The hosted service is also covered by the [Terms of Service](https://aglit.ai/terms/).

### Self-host on your tailnet

Run your own Aglit server inside your [Tailscale](https://tailscale.com) network (your tailnet) and sign in with Tailscale. You need no public domain, reverse proxy or wildcard DNS.

**Preview:** the server package is not on npm yet, so the commands below work only after you build it from source. [packages/server/README.md](https://github.com/Aglit-AI/monorepo/blob/master/packages/server/README.md) has the steps. Teams also need a license key from Aglit: write to [licensing@aglit.ai](mailto:licensing@aglit.ai).

1. In the Tailscale admin console, turn on MagicDNS and HTTPS certificates.
2. Sign in to Tailscale on the server and on every computer and phone you will use.
3. On the server, with the Aglit CLI installed, run the commands below. In the wizard, choose Tailscale, then the tsidp sign-in preset.

```sh
aglit server init local
aglit server validate local
aglit server start local
```

[Self-hosting](#self-hosting) covers the tailnet policy step, other sign-in providers and shared storage.

### Contribute

Read [CONTRIBUTING.md](https://github.com/Aglit-AI/monorepo/blob/master/CONTRIBUTING.md) before you open a pull request. Report vulnerabilities privately, as [SECURITY.md](https://github.com/Aglit-AI/monorepo/blob/master/SECURITY.md) describes.
