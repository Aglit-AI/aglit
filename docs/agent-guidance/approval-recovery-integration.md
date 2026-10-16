# Durable approval recovery

Pending approvals persist their original execution record before registration and publication. Storage failure remains an error rather than publishing a card that cannot be resolved.

Resolution discovers the unique original record under the saved or canonical session path, then rechecks identity, arguments, pending state and ownership inside the write fence. Optional undefined properties are compared using the original JSON representation. Ambiguous records and changed commands remain rejected.

An execution waiter may rediscover a late durable record. Decisions resume only its existing execution owner; another waiter cannot steal ownership or clear a successor's owner field. Native approval policy and task authorization remain authoritative.

These changes integrate the preserved AGLI-2861, 2863, 2869, 2873, 2877, 2879 and 2887 work. Syntax and diff validation do not establish adoption by a loaded runtime; live approved execution remains a separate acceptance step.
