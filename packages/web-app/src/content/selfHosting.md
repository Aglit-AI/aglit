### Advanced setup from source

Run Aglit’s Public API on infrastructure you manage and use your own OpenID Connect (OIDC) identity provider. This setup covers account sign-in and API hosting. For a deployment that includes native desktop or mobile sign-in, remote device control, or high availability, verify those requirements separately.

#### Prepare the installation

1. From a checked-out Aglit repository on a Unix host with Node 24, install the locked dependencies and generate the Public API contracts with `node scripts/sync/sync-public-api-types.js`.
2. Copy `examples/self-host/aglit.enterprise.json` and set your canonical HTTPS origin, OIDC issuer and client ID. Register `https://YOUR_AGLIT_HOST/auth/providers/work/callback` with your identity provider.
3. Copy `examples/self-host/enterprise.env.example` to a private file outside the checkout. Set `ENTERPRISE_OIDC_CLIENT_SECRET` there and restrict permissions to the service account.
4. Configure TLS ingress for the API. Before pairing devices, set a reachable authenticated device ingress in `deviceApiOrigin` and enroll the devices you intend to use.

#### Validate and start the server

From the repository root, validate the configuration, then start the API with a dedicated private state directory.

```sh
node --import tsx scripts/self-host/check-config.ts \
  --config /path/to/aglit.enterprise.json \
  --env-file /path/to/enterprise.env

node scripts/self-host/run.cjs \
  --config /path/to/aglit.enterprise.json \
  --env-file /path/to/enterprise.env \
  --state-dir /path/to/private-state
```

On your deployment, open `/auth/providers` to confirm the account provider is available. Sign in through `/auth/providers/work/start` and open `/api/users/me` to verify your account. Back up the state directory with the installation’s signing keys.

OIDC signs in a human account. Model accounts, device enrollment, team permissions, and approvals are configured separately. The repository’s loopback identity provider is for local testing only.
