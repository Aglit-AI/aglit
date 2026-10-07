# Shared root-workspace guidance

`@aglit-ai/root-workspace` owns reusable IC and manager role definitions and the complete general coding, manager delivery and employee-device management skills. It contains no employee roster, accounts, device assignments or live-state writes. The existing Conventional Commit/public ticket rule is shared unchanged: resolve a task ticket from the canonical workspace Task record; never invent one or substitute an internal UUID. Work without an associated workspace Task uses a conventional subject without a ticket prefix.

Aglit and Demo extend this source base. Aglit adds engineering/release procedures and repo validation details. The standalone `@aglit-ai/demo-workspace` source package adds Demo product/account guidance and Milly's specialization. Mike and Aglit ICs compose ROOT roles; Milly and Demo ICs compose Demo roles. Existing employee IDs, metadata, providers, permissions, tools, accounts and device assignments remain unchanged. The existing Aglit manifest still registers the Demo roster; this source split does not enroll a new live workspace.

```mermaid
flowchart LR
  R[ROOT roles and complete general skills] --> A[Aglit specialization]
  R --> D[Demo specialization]
  A --> M[Mike and Aglit ICs]
  D --> E[Milly and Demo ICs]
  R --> F[Default workspace skills export]
  R --> P[Runtime manager role injection]
```

`default-workspace` exports the shared general skill inventory. Managed skill conversion also assigns exported workspace skills to the root agent; the runtime root skill service reads the global inventory. This establishes source/export adoption, not proof that an installed runtime or saved employee has consumed this revision. No broad saved-state migration is performed.

Saved-agent precedence remains unchanged. Ordinary saved agents keep a nonempty explicit child systemPrompt; otherwise inheritance combines base and child extendedSystemPrompt. Child provider/security settings override corresponding base fields. Managed team definitions remain code-owned, preserving only the existing narrow remote-access/public-chat fields from persisted state. Role composition preserves explicit augmentation fields and is idempotent; it does not grant authorization.

Dependencies use normal workspace package declarations and lockfile links. Focused tests use native Node resolution from each consumer and pack the actual ROOT/Demo packages into an isolated fixture, then load them through ESM, CommonJS and the transpiled actual runtime manager module. Removing the fixture dependency must fail rather than silently redirect to a source path. No package-specific require redirect is used.

Other focused checks compare employee configuration against the merged pre-extraction source, exercise manager role boundaries and custom objectives, and materialize exported skill JSON. The default-root check evaluates its actual skills expression and production JSON writer; it does not run the entire asset/custom-tool build. Canonical manager skill/export parity is checked separately. No dependency installation, heavy build, deployment or live record rewrite is required for these checks.

Release validation still needs normal installed-runtime adoption, supported prompt/skill readback and actual product behavior. Prompt A/B guidance and shared-account work have separate owners and are not included here. A canonical workspace Task mapping must be verified by the coordinator rather than inferred from a PR number.
