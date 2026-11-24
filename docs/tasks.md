# Task chats and lifecycle

The task definition owns task identity. A task chat stores that link, and navigation uses the canonical chat target, including the owning device and agent. This target routes a request; it does not grant access. An explicitly requested missing chat must fail rather than silently opening another one.

A scheduler-generated task can reserve a session ID before the chat exists. The first launch creates that reserved session; later launches resume it once there is persisted conversation history. A reserved ID or launch receipt alone does not prove that a provider is running.

An explicit pause survives provider teardown. A stop event arriving after a pause must not turn the task into a cancelled completion. Lifecycle cards reflect committed task changes and appear in the affected task's own timeline. Preserve the authenticated actor; do not guess missing attribution.

See [Tasks in the project wiki](../.aglit/wiki/product/tasks.md).
