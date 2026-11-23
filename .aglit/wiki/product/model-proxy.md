---
type: feature
title: Model proxy
description: An employee computer can host a chat endpoint. Other Aglit devices reach that model through the proxy.
tags: [models, proxy]
---

A custom model endpoint runs on the employee computer that should host it and listens on loopback. Aglit discovers it, saves the endpoint, and sends chat through the model proxy. Other authorized devices use that proxy. They do not open the loopback port themselves.

The endpoint owns provider login, refresh, and keys. Those stay in the endpoint's own storage. Aglit stores the endpoint URL and the model id, not the upstream secret. Saving an endpoint and receiving a real reply through the proxy are different checks. A direct call to the local port does not prove the proxy works.

`packages/model-proxy-service` is the proxy service. Model settings in the product are where a person adds a custom endpoint and selects its model.

## Related

- [Computer Use](computer-use.md)
- [Chat and tasks](chat-and-tasks.md)
- [Packages](../code/packages.md)
