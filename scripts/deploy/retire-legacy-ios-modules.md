# Original failed TestFlight compiler modules

This explicit recovery covers only the existing seven-job Agle recovery cohort.
It removes individual `.pcm` and `.swiftmodule` files in the two original
`DerivedData/Build/Intermediates.noindex/{ExplicitPrecompiledModules,SwiftExplicitPrecompiledModules}`
caches. It preserves source/history, other intermediate files, products, dSYMs,
archives, manifests, release custody and runtime/session records. It does not
settle publication or add a scheduler. New iOS builds use the separate bounded
shared compiler-cache lifecycle.

Refresh the exact job in authenticated Pipeline storage. Write a private,
outside-Git observation containing `jobId`, `sha`, `action:"resource-release"`,
`resourceId:"testflight"`, `status:"failed"`, original millisecond `createdAt`
and `failedUpdatedAt`, current Unix-second `observedAt`,
`authority:"authenticated-pipeline-ui"`, and the original `evidence` reference.
The observation expires after fifteen minutes and the failure must be at least
48 hours old. These fields record an operator observation; they do not grant access.

Run the reviewed `retire-legacy-ios-modules.cjs --owner-observation <absolute-file>`
through the same source's `with-heavy-deploy-lease.js`, with `--wait-ms 0` and
the existing `AGLIT_PIPELINE_RUNNER_CONFIG`. Review the exact private plan, then
repeat with `--apply`. Both passes require the canonical machine-heavy and
package-store leases, idle lanes, original merged registration/recovery refs,
unchanged source, reserved output producer and closed native source/job output.
Only original same-owner, single-link, unflagged, attribute-free files created
inside the canonical job's producer window qualify; ACLs and unknown siblings
remain protected. Each selected file's bytes and identity are frozen in the plan.
Attribute checks use the bounded native macOS `xattr` command, with unchanged
file identity before and after; macOS Python lacks Linux's `os.listxattr` API.

The outside-Git intent and per-file unlink journal precede removal. Parent
directories and completion evidence are synced. An interrupted or changed plan
is protected; there is no automatic replay or recursive deletion fallback.
Read the completion receipt and actual free-byte delta. Logical module totals
and APFS allocation do not establish net recovery during concurrent writes.
