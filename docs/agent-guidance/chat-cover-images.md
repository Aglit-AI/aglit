# Chat cover images
> Readable guide: [Chat](../../.aglit/wiki/product/chat.md). This file remains the working note.


Recent chats can keep a recognizable cover while tool previews continue changing.
The existing `p1_system` `set_chat_title` action accepts optional `cover_image`:

- Omit it to preserve the current cover.
- Pass an image URI from the current chat, such as an inspected screenshot,
  finished artifact, or generated image, to set a cover.
- Pass `null` to restore automatic previews.

Keep the existing title when changing only the image. Cover selection does not
create a task unless `createTask` is explicitly true. For substantial work, agents
choose an inspected artifact or useful screenshot. When no suitable visual exists,
they use an exposed image-generation capability to create a relevant cover, then
save its returned current-chat asset URI. Generation still follows that capability's
skill and approvals; selecting a cover alone does not start generation.

The backend validates the same agent/session asset boundary used by proof media,
rejects symlinks escaping that session, decodes the image and saves an immutable
384-pixel PNG in the session's artifacts. The session config stores its scoped
URI; it never stores a remote URL or a host filesystem path. The queued config
patch preserves concurrent title and settings updates.

History projects `coverImageAssetUri` and uses it as `recentPreviewFramePath` for
existing clients. Web and native mobile prefer the saved cover to tool frames. Without a saved cover,
automatic previews use the latest updated session-owned visual stream, including
browser and desktop captures. Sessions without usable stream snapshots fall back
to validated tool evidence; native turns do not need the retired `respond_to_user`
action to supply a thumbnail.
Cached history re-reads the selected cover, including clears, while the existing
session-title event triggers the usual history refresh. Images retain existing
authenticated session-asset delivery; identifiers do not grant access.

An explicit title also renames the automatically generated chat task, so task
presentation shows the selected title. Existing workspace task definitions retain their names.
