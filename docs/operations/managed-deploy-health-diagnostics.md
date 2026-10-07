# Managed deployment health diagnostics

The managed deployment sampler records `healthStatus` and `generationHealth` alongside
HTTP status, timing, and availability. These fields preserve the generation's main/remote
health results and error text, so a rejected HTTP 200 response can be diagnosed from the
deployment evidence rather than inferred from its status code.

The acceptance rule is unchanged: only HTTP 200 with `status: "ok"` counts as healthy.
After a healthy baseline, a degraded response fails the strict deployment gate even if
later samples recover. A later healthy observation does not erase a failed deployment.

`packages/desktop-app/scripts/deploy-health-diagnostics.test.js` verifies that an HTTP 200
degraded response retains its generation error and still causes the sampler to reject.
Historical canary captures were removed during repository artifact cleanup. Keep
new deployment and product-check evidence attached to the canonical task/chat.
