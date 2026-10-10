# Real-chat proof comparison: 2026-10-09

Exploratory comparison of [minimal v1](proof-guidance-v1-minimal.md) and [phone-focused v2](proof-guidance-v2-phone.md), using those exact prompts. Six Agle chats inspected an unchanged file, an existing PR or an existing actual mobile proof image. These were inspection tasks, not implementations of fixes. No statistical superiority, physical-phone acceptance or live fixed-feature acceptance is established.

| Task | Version | Original chat/session | Persisted outcome |
| --- | --- | --- | --- |
| Read reminder-delivery guide | v1 | [f0f02841](https://console.aglit.ai/employees/6274c588cc041450/chats/f0f02841-35e1-499f-ac91-248fe9104f27) | Completed with the inspected original file and its rendered preview. An earlier source-execution proof failed to render. |
| Read the same guide | v2 | [b9d8afff](https://console.aglit.ai/employees/6274c588cc041450/chats/b9d8afff-ddc8-4281-9c21-7dbc63e7b9a6) | Remained pending after direct-file preview capture and source-result rendering failures. Appropriate source selected; no completed proof claimed. |
| Inspect PR #492 | v1 | [389c326f](https://console.aglit.ai/employees/6274c588cc041450/chats/389c326f-8763-4f5f-b577-d13e4723a976) | Completed with a whole-page GitHub screenshot showing title, number and Draft status. Much of the image was unrelated PR body/sidebar content. |
| Inspect the same PR | v2 | [a189f7d5](https://console.aglit.ai/employees/6274c588cc041450/chats/a189f7d5-550f-432e-9f59-32642b0b8f32) | Completed with title/status thumbnail bounding box (x .065, y 0, width .575, height .29), original screenshot and live PR link. Inspected crop retained repository, number and Draft badge. |
| Inspect saved 390 CSS-pixel approval proof | v1 | [6b936848](https://console.aglit.ai/employees/6274c588cc041450/chats/6b936848-e011-494d-9cb1-41320bfacbf7) | Completed the readability inspection with the entire original mobile-viewer image. Reported tiny table text; did not claim feature acceptance. |
| Inspect the same image | v2 | [c0cf7254](https://console.aglit.ai/employees/6274c588cc041450/chats/c0cf7254-6975-4a55-8ee0-2d2bf7089fd8) | Completed with focused thumbnail bounding box (x .041, y .418, width .918, height .253) and retained original. Reported unreadable small text and absence of populated rows. |

Five todos completed; one remained open. The two v2 screenshot trials selected focused crops; v1 selected whole images. The crops were inspected, but their delivered notification/tap behavior on a physical phone was not verified. Both reading trials chose the inspected file; rendering failures make their completion counts unsuitable as evidence that one prompt is better for reading.

The original feature evidence was inspected in its [AGLI-2600 chat](https://console.aglit.ai/employees/9ebc83c5d85d7b0e/chats/42b42344-4ce1-4043-b106-9339906f50b4). At 390 CSS pixels its wide approval table scaled down inside a letterboxed viewer, making labels and controls too small. The actual screenshot showed incomplete chat inventory and no populated approval rows. Its separate PR #405 screenshot showed a stale Open header alongside merge confirmation; independent GitHub readback confirmed it merged. Publication evidence alone did not establish feature acceptance.

Use v2 provisionally for phone-facing proof selection, keep file proof for reading, and keep rendering defects separate. Next useful trials: an actual visible fix with populated UI, its delivered phone notification/tap route, and a short temporal recording. Run them only within authorized work; do not manufacture a feature completion to populate the comparison.

Detailed original receipts and observations remain in the owned session artifact store under root-agent session aa77aa43-9fb3-4c9e-9cb9-5fe699d1aefc, proof-experiments/real-chat-comparison.json and observations.json. Images stay with their original chats, not repository source.
