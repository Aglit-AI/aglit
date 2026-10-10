# Real UI proof comparisons, October 9

User requested rapid hint iteration on real chats and useful proof for phone viewing. Trials ran on Miki's installed runtime with supported `p1_task` actions. Direct `p1_chat` was denied; permissions were not changed. Agle's recovering runtime was not restarted. Exact prompts are preserved in [UI hints v5](proof-hints-v5-ui.md).

The first pair, MIKI-2612/2613, assumed an expandable menu that the live homepage did not have. Agents did not claim a menu pass. This was a setup failure, not a hint-quality result. Subsequent navigation trials used observed Console and Hire Employee controls.

| Trial | Actual task | Persisted outcome | Inspected proof judgment |
| --- | --- | --- | --- |
| UI-B1 / MIKI-2614 | Click Console and inspect destination | Completed todo `4f30ccb8-976d-430c-bd57-681f1278afc2` | 1024×464 full-page capture dominated by Loading chat panels. Destination header present, but weak visual explanation of the navigation. |
| UI-B2 / MIKI-2615 | Same Console interaction, focused hint | Completed todo `8a3d8088-1303-472c-95b3-508b7379f107` | 364×68 crop showed only Aglit logo and Miki selector. Readable context, no control or changed result. Rejected despite agent saying it inspected the preview. |
| UI-C1 / MIKI-2616 | Same interaction, before/after hint | Completed todo `21361258-4827-49f8-b834-6de7d0a31a93` | 600×790 pair contains Console button and a loaded workspace chat panel. Better action visibility, but destination context relies partly on added label and unrelated standup panel. Not a strong general example. |
| UI-C2 / MIKI-2617 | Search Tasks for owned MIKI-2614 | Cancelled `not_possible`, todo `0c80f60d-6e62-48c9-8233-c96de49b6730` | Actual capture obstructed by restored loading chat panels; supported typing failed. No false search pass. Environment failure, not positive visual acceptance. |
| UI-D1 | Click Hire Employee and inspect actual request modal | Completed todo `b2d0ff5c-4b7d-4815-aaf7-be771806ccf9` | 1024×1008 pair clearly shows the button and resulting Hire Employee modal. Actual state change visible; whole-page before image wastes mobile space. |
| UI-E1 | Same Hire Employee interaction, component-crop hint | Completed todo `56935bc6-02ad-4e3a-932c-44cc25dd9b81` | 390×624 pair retains the clicked control, modal title and readable request fields. Best mobile-size UI artifact in this round. Captured button is small and modal touches viewport edges; further improvement remains possible. |

Saved proof bytes were retrieved from the exact tool-returned paths and inspected. SHA-256 matched the digest in each persisted todo asset: B1 `c4adf893b1d9438af55dda8aa647c5bfc252eca0fbad08b3c3c800056110fbe3`; B2 `ff27f8646ac1b684b44c352b95c7d22ba1f24c698606730f7bc9958a387a353d`; C1 `a3e199f865fb305c3a1053b8ae7b0104e175a98ebc0e48d2e7428fb36d48e13d`; D1 `e29d5c2db25c688a4d0726858de7611f7864d0030bc2e49dba2dc8de161ac8ec`.

E1's saved asset was also byte-verified: `74e273ede8dab1f1843b357dfd7476d78bd64037d93e9d4d4a7eb82660109da5`, filename `ui-e1-before-after-390.png`. The saved proof itself was inspected at its native 390-pixel width. This establishes a readable artifact preview, not delivery to a physical phone. D1 and E1 exercised the same modal interaction; E1's component crop preserves substantially more readable modal content at the same display width. This is a provisional preference for ambiguous UI state changes, not a requirement to build collages for every task.

Task/run/chat readback identifiers:

- B1: `f0ea2270-6ea2-4f09-b99f-a4d221084393` / `7c9c5eb2-ea48-4d78-9a87-55823b20ad0d` / `d4ed9311-bf99-450c-9c1e-062af98179cb`.
- B2: `cf579e0f-23c6-4236-9bd6-200e6008a955` / `38d59c10-4c5d-4d3f-9f92-37bf2424b73b` / `ef0926da-95e5-4b3b-98a2-c7409aadc720`.
- C1: `e9d3a048-3181-44c6-b79b-17cded34e629` / `e7c423bd-6a46-4799-bedf-a4430cd2adbe` / `97a77a27-4820-4833-939d-8343b8df8b7f`.
- C2: `f1d01fd1-539d-4ad9-8df1-a2699dbb21c8` / `68a57b6a-58e1-40b6-b72c-8b5d0e8af6e9` / `bf60b0ad-4138-4c3e-8995-9bb54c374b48`.
- D1: `7af33b7d-e3ac-4425-87f8-5ad2c7d6725f` / `2cc77326-f492-4db2-95b3-ab3adc4d16d7` / `6a7def47-98af-4c6b-9e4e-a3d3dea1190b`.
- E1: `1166e373-5e93-443e-9ed9-7b40221dc280` / `4000d26b-b72e-4253-8ea6-1f81da793889` / `2c4c180d-073e-42f7-987d-79e7de1e7b8b`.

All exercised viewports were 1024×464 CSS pixels. These tasks establish UI navigation/modal inspection only. They do not establish an implemented bug fix, signup/submission success, desktop readiness, responsive behavior or physical-phone acceptance. D1/E1 support retaining visible action/result together and inspecting a component crop at phone width; B2 shows that “focused” alone can actively make proof worse. No universal winner is established.

The corrected batch helper created and started D1/E1 through the supported interface, collected real provider/tool activity, and a repeated D1 dispatch preserved its task/run IDs without sending another run. Installed MCP connection took about 1–2 seconds and task calls about 40–450 ms. Agent work took roughly 2–5 minutes; E1 completed its todo 117 seconds after task start. Use this direct task/readback loop for iteration; inspect exact artifacts separately rather than navigating every chat window.
