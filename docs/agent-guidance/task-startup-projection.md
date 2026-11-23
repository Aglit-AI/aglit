# Task startup persistence
> Readable guide: [Tasks](../../.aglit/wiki/product/tasks.md). This file remains the working note.


Provider launch follows committed canonical run history and task activation. Activation checks the same run, task, session, unexpired owner lease and starting state in one SQLite transaction. Initial persistence failure retires only that exact owned startup and preserves newer or terminal projections.

Provider attachment advances matching pending history and latest-run metadata in its transaction. Awaiting persistence settlement prevents an abandoned timeout promise from overwriting an attached or stopped run later.

This integrates Mike's preserved standup development and validation source. Focused syntax and source checks are recorded separately from loaded runtime validation.
