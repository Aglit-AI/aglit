# Prompt injection boundaries

Muse reference: [Meta security architecture](https://research.meta.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse), reviewed October 29, 2026.

Skill installation, recommendation, publisher identity, and browser-provided catalogs
are not authorization. Saved and global native skill packages, action files and
recommended skill fields are delivered as explicitly untrusted JSON workflow data.
Delimiter characters and JavaScript replacement tokens are escaped without losing
source content. This preserves workflow detail while preventing textual delimiter
breakout and replacement-token expansion in prompt macros. Models must still treat
the data as reference material within the authenticated task. Serialization is a
model-facing defense, not an execution sandbox or a guarantee against injection.

Custom and third-party MCP result metadata cannot supply the runtime's authenticated
user-message field or user-initiation flags. Native runtime metadata is attached
outside those provider-result boundaries. Proof and non-user source metadata remain
available.

Consumer intelligent approval requires approval for a mutation when its agent risk
score is absent or malformed. Valid low scores keep the existing behavior; this change
does not turn the score into an independent security verdict. Sensitive-action policy
and explicit read-only/all approval modes continue to apply. Calls outside consumer
mode and explicitly exempt actions retain their existing policy.

## Classifier assessment and remaining work

Muse's full credential broker, isolated Sentinel, egress mediation, and classifier
ensemble are not reproduced by this change. Browser text, screenshots, downloads,
email, files and tool results remain untrusted under the shared root policy; there
is no new browser classifier or image scanning in this patch.

[Meta Prompt Guard 2](https://github.com/meta-llama/PurpleLlama/tree/main/Llama-Prompt-Guard-2)
is an open-weight classifier under the Llama 4 license, not an interchangeable
open-source implementation of Muse's Sentinel. The Apache-licensed
[Protect AI classifier](https://huggingface.co/protectai/deberta-v3-base-prompt-injection-v2)
is archived and explicitly describes English-only and jailbreak limitations.
Neither is installed, called remotely, or used as an authorization authority here.
A future local detector needs measured false positives, long-input coverage,
latency/resource limits, artifact integrity, and fail-closed action handling before
production admission. A classifier miss must not bypass deterministic permissions.

## Local evidence

On Brian's original physical host, the existing checkout and dependencies executed
the changed source functions directly: consumer approval policy, provider metadata
sanitization, native saved/global/action skill materialization and deletion, and the
real system prompt builder with appended recommendations and configured skill
macros. Malicious skill fixtures included fake runtime messages, closing delimiters,
newlines, and dollar replacement tokens; they remained source data. Ordinary reads,
valid scores, sensitive-action gating, proof metadata and ordinary skill content
retained their expected behavior. Focused strict TypeScript checking passed for the
three dependency-free boundary modules. No live browser/model attack-resistance or
release acceptance is claimed. No deployment or traffic change was performed.
