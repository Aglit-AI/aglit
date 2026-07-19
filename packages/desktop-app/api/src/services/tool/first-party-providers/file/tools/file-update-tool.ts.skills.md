---
name: Prevent Destructive File Truncation
kind: coding-cuj
target: p1_file
---

# Prevent Destructive File Truncation

Validate this CUJ through the real local `p1_file` runtime after changing file update, write,
revert, patch, backup, preview, or asset-history behavior.

1. Create a temporary text file larger than 8 KiB with a known SHA-256 and line count.
2. Call `p1_file` `action="update"` with only `file_path` and snippet-sized `content`.
3. Verify the tool rejects the selector-free replacement and the file SHA-256 is unchanged.
4. Call `p1_file` `action="revert"` with snippet-sized `target_content` and no destructive
   authorization. Verify rejection and the unchanged SHA-256.
5. Perform one targeted `old_string` replacement and verify only the intended text changed.
6. Perform an intentional full replacement using the exact current SHA-256 and line count, then
   verify the written file hash and backup path.
7. Attempt the same full replacement with a stale SHA-256. Verify it is rejected and the file is
   unchanged.

Completion requires tool-response evidence plus before/after hashes from the same runtime run.
Unit tests and direct filesystem calls are supporting evidence, not the manual runtime pass.
