# Notifications

The authenticated attention stream is per user, not per device. The verified principal selects the stream; callers cannot choose a different user. It updates attention state, while native push delivery uses its own recipient and device checks.

Task push is scoped to the initiating requester and explicitly selected workspace members. Authorize the normalized recipient scope again before selecting devices. A task without a recorded requester cannot add explicit recipients; do not substitute the signed-in device account. A legacy task with a requester but no explicit scope is requester-only.

Approval decisions go to the device and chat that issued the request. An authenticated teammate who can access that device and the chat's notification audience can decide without impersonating the requester. The owning runtime still enforces holds and native confirmation. A card that cannot accept an inline decision links to the original chat instead.

Tool previews use the same renderer as chat. Capture the whole component and fit it inside the square attachment without cropping. Use only execution-scoped frames when the renderer needs them.

See [Notifications in the project wiki](../.aglit/wiki/product/notifications.md).
