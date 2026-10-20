# Model Proxy production verification

The package-owned `deploy:verify-production` command is a separate, retryable
stage after `deploy`. It reads the exact clean admitted source and existing
`dist/build-source.json`; it does not fetch source, build, install, upload,
allocate listeners, promote routing, retire services, reauthenticate or change
the original Mike identity or Codex homes.

The verifier resolves the existing canonical `models.aglit.ai` Cloudflare tunnel
route and its actual loaded Mike listener. The saved release manifest, selected
release directory, source, compiled runtime hashes, Codex package version and
CLI selection must match. Native PID/birth, plist and auth-home policy hashes
are checked before and after. Missing or ambiguous identity stops verification.
Credentials and home configuration values are never included in its result.

It reuses deployment's unsigned-request rejection, signed response completion,
native Codex model discovery with the pinned CLI query, and separate generic
model envelope checks against both the native listener and the public origin.
The Codex backend and exact worker signer must match; no Grok substitution or
new principal can satisfy the verification. The existing deployment continues
to perform the same checks during promotion.

Provider reads use the documented [Get Tunnel configuration API](https://developers.cloudflare.com/api/resources/zero_trust/subresources/tunnels/subresources/cloudflared/subresources/configurations/methods/get/).
The account, tunnel, remotely managed source, configuration version and ingress
digest must remain identical after verification. Its read-only deployment mode
rejects any attempted tunnel write and exits before promotion or retirement.
A failed verification preserves the saved release and requires inspection;
retrying this stage never republishes it.

Native inspection uses noninteractive SSH, a ten-second connection timeout and
bounded native calls. The shared serving-verification child has a ten-minute
command budget; individual provider and inference requests retain their existing
shorter limits. A timeout remains a failed verification and never authorizes
publication or an unknown native retry.
