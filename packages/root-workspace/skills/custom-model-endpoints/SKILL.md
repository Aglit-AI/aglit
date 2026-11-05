---
name: custom-model-endpoints
description: Run, register and verify a custom chat model endpoint on an Aglit employee device, including on-device models and authenticated upstream providers.
---

# Custom model endpoints

Run custom model endpoints locally on the employee device that will host and proxy the model. Bind to loopback by default. Use `p1_system` with `action: model_proxy_read` and `model_action: discover` (`endpoint_url`), then `action: model_proxy`, `model_action: save` (`endpoint_url`, `model_id`, optional `name`). Inspect `action: model_proxy_read`, `model_action: list` for the saved snapshot and revision. Use `model_action: delete` with `connection_id`, `model_id`, and `expected_revision` to remove a model; `configure` sets either `enabled` or `connection_id`, and `publish` changes model sharing without enabling remote access. These are the same tool operations used by the UI. Users can also register the local URL in User Settings → Model proxying → Add custom endpoint, then select its model and save. Other authorized devices use Aglit's existing model proxy; they do not connect directly to the local endpoint.

The endpoint owns all upstream authentication: provider login, OAuth refresh, API keys and required headers. Keep those credentials in the endpoint's protected local storage or process environment. Aglit only calls the endpoint URL; do not ask the user to copy upstream credentials into the custom endpoint dialog, expose credentials in URLs, or publish a local endpoint directly to the internet.

Provide OpenAI-compatible GET /v1/models for discovery and POST /v1/responses for inference. When requested, return actual Responses SSE events, including output text and completion. A model ID may be entered manually when discovery is unavailable. Choose a distinct model ID when another account already publishes the same ID.

Verify a real save and persisted readback, select the saved connection, and send a real inference through Aglit's native model proxy. For cross-device claims, also verify the existing authenticated remote-device hop. A discovered model list, mock response or successful direct endpoint request alone does not prove proxy operation. Inspect the actual response and show the relevant UI screenshots. Preserve existing accounts/publications and remove owned temporary test settings and processes afterward.
