# Terminal sessions

## Input

`p1_terminal` with `action: "type"` sends text literally. Use `submit_command: true` to send Enter separately. Enable `interpret_escape_sequences` only to send textual key notation or escape sequences deliberately.

Remote input goes to the explicit workspace, device, agent, chat, stream and terminal, not the device selected in the header. Switching targets, disabling input or closing the view drops unsent input. In-flight requests can finish on their original target but cannot affect the new target's queue.

## Output

Chat previews separate command output from transport metadata. A submitted command shows output from that command, not an earlier PTY redraw. Until its exit code is recorded, treat it as running even if a status sample says idle. Use `view` with `wait_seconds` before sending another command.

If a `view` finds no new output, its preview can reuse the same terminal's last captured read and flag it as `outputUnchanged`. It does not count as new output. A terminal without a previous read has no transcript to reuse.

## Links

An authorized [session resource link](session-resource-links.md) opens the existing terminal in the originating chat's scope. It does not create a terminal or substitute another target. Closing the view leaves the chat route unchanged.
