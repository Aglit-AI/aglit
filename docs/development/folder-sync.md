# Shared project files

> Readable guide: [Project files](../../.aglit/wiki/product/folder-sync.md). This file remains the working note.

A registered project lives on its source Mac. On sign-in, enrolled computers automatically discover the projects shared with their account. Opening a project on Windows or Mac mounts its encrypted SMB volume. Android and iOS access the share through the mobile Files client. Changes go directly to the original folder. Access requires the source to be online. See [mobile project access](mobile-folder-sync.md).

For Windows Local Dev, open the registered Staging project and run `node scripts/dev/dev.js --preset=lean` from its mounted drive. Dev maintains a local build folder for that project under Aglit Drive (Staging), where it keeps the Windows dependencies and generated files. Make source edits in the mounted project.

The rest of this file used to describe two-way replication. That design is retired and has been removed.

## Recovering an interrupted edit

In Team settings, open Projects and refresh to see each responding computer’s connection state. Connected describes the mount. It does not prove a particular save reached the source. On Windows, use the registered project or the Shared link when older folders occupy both display names. Keep old folders intact until you have compared their files with the source.

The Console File Editor verifies complete text against its read receipt. It refuses partial or reformatted previews. Save checks the latest version, combines separate line ranges, and asks for review when changes overlap. Compare the original, draft and shared version, edit the result and choose **Save resolution**. **Download draft** saves a separate local copy. A save with an uncertain outcome keeps the draft so you can **Check again** before retrying. The connected computer reads back a successful save.

For a non-sensitive file you can opt in to keeping the original and draft in this tab across reloads. Reopen the same file in the same conversation for recovery. Saving or discarding removes the stored draft. Closing the tab can lose drafts. This does not provide offline access to a project.

## Agent recovery

Aglit file tools reserve target paths within one runtime and recheck text before writing. After an uncertain write, inspect the saved version and session backup before deciding whether to repeat an edit. Coordinate ownership separately for different computers, external editors and terminal commands.

If a recovering task cannot open its registered project before provider startup, Tasks shows **Waiting for sync**. The run returns to the queue, releasing execution capacity. Aglit checks the project again before admitting the same run. User holds and approval decisions still apply. This recovery does not certify output files or undo external writes.
