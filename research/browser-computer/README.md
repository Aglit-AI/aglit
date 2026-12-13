# Browser computer research

This is a parked experiment. Start with the [mini computer](try-room/README.md)
for the desktop, shared files, terminal, Chromium and local assistant. The
[WebVM lab](browser-lab/README.md) records the earlier lightweight browser trials.

Only the explicit research build loads `try-room/console.patch`. The Vite
plugin applies it in memory to four Console modules and writes the bundle
outside the checkout. If the Console changes, refresh the overlay here.
Keep the normal app, its native bridge contract and release inputs independent
of the experiment.

## What worked in the prototype

- Chromium in a Debian guest rendered Yahoo and Wikipedia. The guest runs in
  a browser worker, but internet access still needs the private Wisp relay.
  Cold startup took around 30 seconds in one run. Allow for a roughly
  485 MiB image and a 2 GiB guest memory budget.
- Chrome's Gemini Nano selected a single action through constrained JSON.
  The demo executed it. This did not exercise MCP or visual screen control.
  The assistant's page reader fetched text separately from Chromium.
- Simple file reads and writes worked. Multi-step requests were unreliable.
  Nano confused line counts with comparisons, returned zero for a budget
  totaling 2,820, and needed CSS corrections for a potato website.
  Asked to research San Francisco rockfish, it tried an echo command.
  Given the Wikipedia URL, it extracted the correct scientific name.

These are observations from a few manual trials. A useful next experiment
would compare single actions with a loop that feeds each tool result back
to the model and checks the final file or page against the request.
