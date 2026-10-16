# Unmanaged local employee setup

The responsive `UnmanagedEmployeeSetup` form in `@aglit-ai/shared-ui` is intended for the host Electron web shell and web/mobile-sized viewports. It does not start a guest, publish a device, create an invitation, or grant access by itself.

The host supplies authenticated requester email and registered hardware display name separately from the employee display name. The form and typed caller reject an employee name that matches the computer name. Additional invited emails are configuration intent only.

`toUnmanagedEmployeeSetupPersistIntent` maps the form draft to a typed persist intent with `anywhereAccessEnabled`, `published`, and `grantsAccess` forced off. Pass that intent to Agle's existing generated OpenAPI client when the authenticated route exists. Do not invent lifecycle endpoints from this UI package.
