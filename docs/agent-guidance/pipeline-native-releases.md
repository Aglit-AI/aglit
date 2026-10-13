# Pipeline native releases

Build selects a registered Staging device and produces its native platform without deploying it. A native runner claims only jobs for its platform; legacy claims default to macOS. The ingress and generated API contract accept the same platform enum and reject unknown inputs.

A sealed candidate targets only devices for its admitted platforms. An explicit incompatible device is rejected. Demo promotion requires every Squad device on those platforms to have served that exact candidate and passed post-deploy sanity. Independent native candidates never borrow another candidate’s canary proof.

Queued top-level commands can be cancelled through Pipeline using their exact observed update revision. Running, dispatching, uncertain and active workflow operations cannot be cancelled through this control. The cancellation and operator are retained in job history; device processes and native maintenance tasks are untouched.

An operator may record a capacity-only exception for one deployment and device after its sanity workflow succeeds and a fresh guest sample proves it is below 50 GB. This preserves the cleanup task and its native approval, does not claim completion, and retains the native installation disk, signing, identity and health checks. Stale or unavailable capacity and non-cleanup workflows cannot use this exception.
