# Chrome Web Store publishing

Update the existing **Aglit AI** item. Never create a replacement listing merely
because the local development extension uses a different key.

- Publisher: `7767c08c-ee13-44ac-b013-7a20d8f9511b`
- Store item: `bbobmchijgohbkajmidhccpdgmdfinno`
- Public identity: `packages/chrome-extension/store-identity.json`
- Service account: `allen@aglit.ai`
- Credential: Apple Passwords → **Aglit Labs** →
  `aglit-chrome-webstore-service-account — 1 of 2` and `— 2 of 2`.
  Concatenate the two password values in order, then base64-decode to recover
  the JSON key. These entries were read back and verified against the working
  API credential. Never log their values or commit the decoded key.

The service account is linked to this publisher and has no project IAM roles.
Use a signed JWT with the `https://www.googleapis.com/auth/chromewebstore`
scope to obtain a short-lived access token. Obtain fresh credentials through
Google Cloud if needed; preserve existing keys and require confirmation for
new publisher grants or persistent keys.

## Prepare the candidate

Run from the existing owned checkout:

```sh
node scripts/deploy/prepare-chrome-extension-submission.cjs <new-absolute-Pipeline-output-directory>
```

The command packages browser assets only, applies the verified Store public key,
and prepares the existing Aglit desktop icon and five Mac store screenshots at
1280×800. It does not install an extension, upload a package, or submit a review.
Managed extension preparation continues to preserve per-device keys.

Before submission, verify the current Store version, ZIP manifest, public key,
referenced browser assets, required permission explanations, and data disclosures.
The bundled browser implementation can handle website content, browsing activity,
authentication flows and user-selected data. Do not claim that it handles no user
data or that all processing is local. Keep the declared remote-code behavior
consistent with task-specific browser instructions and user-authored scripts.
The browser implementation is MIT-licensed iFurySt/open-browser-use, pinned in
`open-browser-use-receipt.json`; its redistribution license is included in the package.

## Upload and review

Use the Chrome Web Store API v2 to upload the candidate to the existing item.
Replace the legacy listing images with the prepared Mac screenshot gallery and
save the draft. Reconcile the actual placements and remove the prior images;
a successful package upload does not update listing artwork.

Submit with `publishType: STAGED_PUBLISH`, `skipReview: false`, and
`blockOnWarnings: true`. This requests review and holds publication after approval.
Do not change it to automatic publication without authorization. Read
`fetchStatus` afterward and verify the submitted version and `PENDING_REVIEW`
state separately from the currently published version. Capture the dashboard
result and retain a non-secret receipt under Pipeline output.

Chrome's extension-based browser controls may reject the protected Web Store
console. Use supported native Chrome controls when this is a browser capability
limitation; never work around an explicit safety-policy denial. Google may also
require the human's passkey verification. Do not ask for their Mac password.

After saving and verifying credential readback in Apple Passwords, remove owned
temporary downloaded keys and access-token files. Keep secrets out of ZIPs,
screenshots, command output and source history.

## Release acceptance

Store review does not establish that the downloadable Desktop/Host release has
adopted these source changes. Exercise fresh guest setup, original managed
identities, browser control, user scripts and passkeys on the applicable real
platforms before releasing the held update. Compilation, ZIP inspection and a
review submission do not substitute for that behavioral validation.
