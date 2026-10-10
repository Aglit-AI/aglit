# Todo response reminders

While a provider session has unresolved todos, ordinary tool results independently sample short todo-progress and proof reminders at 20% each. Checklist add/view/completion checkpoints include both. Existing runtime guidance is preserved. Queue messages and completed native handoffs receive no additional instruction.

Visible bug fixes use an inspected screenshot or recording of the finished product. Reading or reviewing a file uses that inspected file. These reminders do not add a review agent or change the todo completion contract.

The backend writes `_meta.x_aglit_ai_hint`. The shared MCP business-output adapter copies runtime messages into native text content so clients that hide metadata still send the guidance to the model. Response truncation preserves that text.
