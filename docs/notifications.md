# Notifications

The authenticated attention stream is per user, not per device. The verified principal selects the stream; callers cannot choose a different user. It updates attention state, while native push delivery uses its own recipient and device checks.

Task push is scoped to the initiating requester and explicitly selected workspace members. Authorize the normalized recipient scope again before selecting devices. A task without a recorded requester cannot add explicit recipients; do not substitute the signed-in device account. A legacy task with a requester but no explicit scope is requester-only.

When an authenticated human starts a new Console chat on a computer assigned to one team, the account server checks whether the starter belongs to a squad on that team. It signs the team, starter, computer and new chat ID. Forks, project Oncall chats and older unscoped chats keep their existing audience.

For a signed chat, the computer asks the account server for current accepted members of the starter’s squads before publishing attention or delivering push. Overlapping memberships count once. Joining or leaving a squad changes future delivery for those chats. Direct invitations remain independent. If the roster cannot be verified, the computer uses only the existing explicit audience. Team device permissions, notification preferences and native approval checks still apply.

Approval decisions go to the device and chat that issued the request. An authenticated teammate who can access that device and the chat's notification audience can decide without impersonating the requester. The owning runtime still enforces holds and native confirmation. A card that cannot accept an inline decision links to the original chat instead.

Tool previews use the same renderer as chat. Capture the whole component and fit it inside the square attachment without cropping. Use only execution-scoped frames when the renderer needs them.

See [Notifications in the project wiki](../.aglit/wiki/product/notifications.md).

## Team alerts on Mac and Windows

Computer Use listens for live desktop notifications on the signed-in account stream,
including in tray-only mode. An authorized chat participant can get a banner for
activity on another computer without registering a phone or keeping a browser open.
The sender includes the chat category on the signed attention request. The server
checks role and category preferences separately for each recipient. Muting a category
does not clear the Console inbox. Pipeline notices use a separate preference and
are excluded from these chat banners.

Mac and Windows combine routine alerts per account, device, employee and chat for
30 seconds. A quiet banner shows the latest update and count. Approvals bypass
the group and request sound. The device name appears only if absent from the title.

The desktop app requests the original notification title and body from the source
over the encrypted device channel. The source checks viewer and recipient access.
An offline source, unavailable details or denied access leaves a generic alert.
OS preview settings apply, including on the lock screen. When the latest event has an eligible saved session image,
the source includes a bounded JPEG thumbnail in the encrypted response after
authorization. Native notification settings determine how the image appears.
Missing or unreadable images leave the message visible. On Mac, select Persistent in Notifications. Clicking opens the original
chat in the Console, where normal access checks apply. The stream carries no chat
text or action credentials. Desktop banners are live only and do not replay on reconnect.
Enable notifications for Aglit Computer Use in System Settings or Windows Settings.
