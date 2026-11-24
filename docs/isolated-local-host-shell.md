# Physical Mac setup session

The installed Customer Host uses a dedicated private profile on a physical, unmanaged Mac. It does not use the regular or managed Aglit profile. Startup rejects virtual hardware, inherited profile overrides and unsafe profile paths.

The loopback `/local-host-session` API requires local SDK authentication, the matching active OAuth owner and that owner's active task. Native confirmation grants a five-minute lease for one setup window. The lease permits opening, capturing, clicking and closing that window only; it does not grant OS input, guest activation, inference, account enrollment or Anywhere Access.

Stop, task completion, cancellation, sign-out and app quit revoke the lease and close its target. Revoked operations cannot return captures or results. A new approval is required after revocation or expiry.

The separate development shell is not the customer installer or a managed runtime entry. Do not use it to bootstrap an installed customer session. For guest activation and its separate authority, see [Customer Mac guest provisioning](customer-mac-guest-provisioning.md).
