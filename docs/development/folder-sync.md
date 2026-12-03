# Shared project files

> Readable guide: [Project files](../../.aglit/wiki/product/folder-sync.md). This file remains the working note.

A registered project lives on its source Mac. On sign-in, enrolled computers automatically discover the projects shared with their account. Opening a project on Windows or Mac mounts its encrypted SMB volume. Android and iOS access the share through the mobile Files client. Changes go directly to the original folder. Access requires the source to be online. See [mobile project access](mobile-folder-sync.md).

For Windows Local Dev, open the registered Staging project and run `node scripts/dev/dev.js --preset=lean` from its mounted drive. Dev maintains a local build folder for that project under Aglit Drive (Staging), where it keeps the Windows dependencies and generated files. Make source edits in the mounted project.

The rest of this file used to describe two-way replication. That design is retired and has been removed.
