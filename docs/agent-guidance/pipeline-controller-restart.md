# Restore the selected Pipeline worker after process loss

The native controller supervisor restores a `ready` selection using its original
committed activation binding. The worker checks that exact binding against its
durable catalog and reattaches retained execution owners through the canonical
parent before activation. A new process or an absent old PID does not prove
underlying command closure.

An unfinished controller drain can survive a VM reboot. The same activation may
reopen with that drain preserved, so reads and the existing verified handoff can
proceed. Repository refresh and new package admission remain held by the drain.
A different activation, a closed drain or a saved handoff cannot use this path.
Normal handoff still requires the original owner-transfer proof and actual
worker closure; restoration neither clears the hold nor replays package work.

On original Agle, the catalog and ready selection shared activation
`34758201-dd66-4062-8e7b-c5cccb19195f`, while the catalog retained unclosed drain
`a1ce1421-de6c-4570-ad08-c81619339809` from before the VM restarted. The earlier
restore path created a new binding and activation rejected any drain, stranding
the selected worker. Source validation does not establish installed adoption;
verify the real worker, preserved drain, owner transfer and repository catalog
through the normal device service after rollout.
