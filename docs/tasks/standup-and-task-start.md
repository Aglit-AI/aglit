# Standup and task start
> Readable guide: [Tasks](../../.aglit/wiki/product/tasks.md). This file remains the working note.


The root, manager and IC prompts share concise outcome guidance. All retain Amazon leadership principles, general Aglit conventions and regular skill improvement from verified lessons. Managers delegate and may do work when employees are overloaded. Substantial work stays in tasks; ordinary steps, corrections and evidence stay with their existing task. Separate reviews are optional unless protections require them.

Standup sends a short follow-up in the existing persistent chat. It advances ready work and changed blockers rather than auditing every unfinished task or device. Runtime cadence and existing task/chat identities remain unchanged.

Task Run declares the workspace filter and strict matching already enforced by TaskTool. The UI derives this filter from the selected authenticated task scope, rejects a conflicting payload before dispatch, and does not send the legacy default-workspace fallback. Unknown inputs still fail schema validation and task authorization still runs before execution.

A draft without a chat must be started with Run; Continue follows an existing task chat and does not itself imply a new run was launched. Check the returned run and fresh activity before claiming execution.

Chat history preserves an empty session with its persisted task identity, so a new project chat opens before its first message. Unrelated empty sessions remain absent; existing chat authorization is unchanged.

Validation: 20 scoped-task hook cases, one empty-task-chat regression, five root-role composition cases, and three skill export/cadence cases passed. Tool-schema generation and strict-schema validation passed. The Aglit workspace passed its modular TypeScript check using a task-local copy of existing compiled type declarations.

Historical runtime evidence is the AGLI-2642 notification project and AGLI-2643 run `9f8e2ae7-cda0-41b9-bce9-ae183d7da10f`: Run failed on undeclared arguments; the project chat had metadata and an empty timeline; the manager produced diagnostics while implementation owners remained paused. These changes are source-validated. A comparable run using the new live prompts/build has not been performed, so improved agent delivery and live UI acceptance remain unverified until authorized runtime adoption.

The 2026-10-05 live checkpoint confirms AGLI-2642 is a separate project with eight linked tasks. Its description now holds product requirements and owner responsibilities without repeated coordination-only holds. Continue delivered a follow-up to Miki's existing AGLI-2594 chat, but his older runtime's higher-priority prohibition on isolated worktrees prevented implementation. Chat-level corrections cannot replace that runtime policy. Mike's replacement remained unpromoted after an early Electron startup error: the sealed delta had deleted baseline unpacked dependencies, including `undici`. The packaging fix preserves baseline dependencies, replaces supplied packages individually, and stages the SDK HTTP dependency explicitly. Fifteen focused deployment regressions pass; live runtime adoption and subsequent source progress still require verification.
