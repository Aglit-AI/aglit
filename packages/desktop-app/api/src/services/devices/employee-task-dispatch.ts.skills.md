---
kind: cuj
target: employee-delegation
---

# One canonical ticket across manager and employee

1. Create an employee task from a manager whose ticket counter differs from the employee's.
2. Confirm the manager reserves the ticket before dispatch, both records retain that exact ticket and task ID, and manager `get`/`get_run` succeed.
3. For an older task created without a canonical ticket in its persisted signed delegation envelope, verify one initial adoption repairs the manager ticket and records the employee's old ticket as `legacyTicketId`.
4. Verify a mismatched creation scope or second ticket change is rejected without writes. Confirm the existing employee session continues and the manager can read progress after repair.
