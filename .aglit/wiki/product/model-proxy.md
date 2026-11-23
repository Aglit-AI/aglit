---
type: feature
title: Model proxy
description: You pick a provider and a model on a computer. Other devices you trust can use that model through the proxy.
tags: [models, proxy]
---

You pick a provider and a model where you set the computer up: in Computer Use, in Host setup, on the phone, or with `aglit models setup`. The list you are shown is the list that computer can actually use. A name in a menu is not proof the model will answer.

A pool is several accounts for the same provider. Choose the pool as that employee's connection when you want requests shared across those accounts. Related requests stay on the same account when they can.

The computer that holds a login can allow another enrolled computer to use it. That other computer picks the change up the next time it syncs. The original computer is the one that refreshes the login. Replacing a key means allowing the new one on purpose.

```mermaid
flowchart LR
  You[You pick a model] --> Computer[This computer]
  Computer --> Account[An account or a pool]
  Computer --> Endpoint[Or a local endpoint]
  Other[Another enrolled computer] --> Computer
```

One way to reach a model is a small endpoint on the employee computer. It listens only on that computer. Aglit remembers the address and the model id. Your other authorized devices send chat through the proxy. They do not open that local port themselves.

The endpoint keeps its own login and its own keys. Aglit stores the address and the model id, not the upstream secret. Saving the endpoint and receiving a real reply are different checks. Calling the local port yourself does not prove the proxy works.

Choosing a model on the phone does not copy another computer's login onto the phone. If you pick a remote computer, you get the models that computer admits.

The proxy service is `packages/model-proxy-service`.

## Related

- [Computer Use](computer-use.md)
- [Chat](chat.md)
- [Host](host.md)
- [Mobile](mobile.md)
