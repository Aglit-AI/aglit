# Rapid-fire real-chat hint trials, October 9 evening

The user authorized rapid comparisons of short hints across real tasks. These are inspection tasks, not bug-fix acceptance. Six prompts were submitted through authenticated Miki chats between 22:35 and 22:42 America/Los_Angeles. The eight-trial plan also included a live Tasks UI pair; those two were not dispatched before browser control failed. No synthetic fixture or newly written verification receipt was used as the requested outcome.

Exact hint strings are preserved in [short hints v4](proof-hints-v4-short.md). All prompts requested one todo and proof before closure, prohibited code/deployment/existing-task changes, and required honest blockers. The PR pair inspected live PR561’s title/status. The reading pair inspected the installed Completion proof recommendation and explicitly allowed file evidence. The check pair ran read-only `git diff --check` in the existing checkout and limited the claim to tracked unstaged whitespace.

| Trial | Hint | Observed result |
| --- | --- | --- |
| P01-Miki | outcome-1 | Agent ran the inspection, completed a todo, and attached a GitHub screenshot showing the PR title and Draft badge. The saved image was opened and visually inspected. |
| P02-Miki | phone-1 | Agent ran the inspection, completed a todo, and attached a header crop with repository/title/Draft context and a live link. The saved image was opened and visually inspected. No readability advantage over P01 was established. |
| P03-Miki | outcome-1 | Completed reading todo with the original installed SKILL.md attached. Final response explicitly says its generated preview truncates before the recommendation. Right source, inadequate answer visibility in the preview. |
| P04-Miki | counterfactual-1 | Completed reading todo with the same original skill attached. Explicitly acknowledged the preview shows only opening text. The hint did not resolve this failure. |
| P05-Miki | outcome-1 | Persisted completed todo and attached terminal-image proof; reported exit 0 with no diagnostics, scoped to whitespace inspection. The image itself had not been opened by the evaluator when control failed; visual quality remains unscored. |
| P06-Miki | caption-1 | User prompt and agent response confirming execution intent were observed. Final result, persisted todo closure and artifact were not yet inspected. Pending, not a successful trial. |
| P07 / P08 | outcome-1 / counterfactual-1 | Planned authenticated Tasks filter inspection pair; not dispatched. |

Owned chat routes recovered from surfaced session artifacts:

- [P01-Miki](https://console.aglit.ai/employees/9ebc83c5d85d7b0e/chats/7a707dd2-516b-47de-9f07-5f68eda2421e)
- [P03-Miki](https://console.aglit.ai/employees/9ebc83c5d85d7b0e/chats/d45d577b-a3c3-4e36-8a53-f8924e2c5ac5)
- [P04-Miki](https://console.aglit.ai/employees/9ebc83c5d85d7b0e/chats/dfdadd61-ce82-48bf-b505-f439395b0733)

Other trial IDs remain searchable by their exact P02-Miki/P05-Miki/P06-Miki chat titles on Miki. Their canonical session IDs were not extracted before the control failure; do not invent links or duplicate the dispatch to obtain them.

## Findings and limits

The PR pair selected suitable live evidence. Both reading trials selected an appropriate file but failed to make the relevant answer visible in its preview. The counterfactual hint alone did not improve this. The next useful test is a short instruction to show the exact supporting passage in the delivered proof while preserving the original file. A separate rendering investigation may be necessary; prompting cannot establish that the viewer is fixed.

All trials were on Miki; this is a small exploratory comparison with existing skill guidance still loaded. There is no measured winner, no physical-phone acceptance, no live feature-fix comparison, and no evaluated caption-1 outcome yet. The evaluator’s expanded PR captures were also clipped at the browser’s visible right boundary, so neither is scored as passing phone readability. Agent reports about original retention were not independently checked through a fresh download.

The old Agle page initially displayed “Starting chat” with an unknown sender, then restored the prompt to its composer. That attempt was not counted as a dispatched trial. A clean Miki page accepted the actual P01 prompt and showed subsequent tools and saved outcome. Later computer-use calls timed out and the control server failed initialization; the supported employee lookup also timed out (execution b81407cb-2f83-4e2c-9de9-fe7e92cb523c). Keep these transport failures separate from hint quality. No approval, identity, or signing boundary was bypassed.
