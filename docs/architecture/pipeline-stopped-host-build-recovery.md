# Stopped Mac host build recovery

The normal Pipeline history action **Reconcile stopped host build** can inspect an uncertain Mac host-controller build which has no sealed build or host installation receipt. It never reconciles a host deployment or claims successful compilation, signing, installation, or guest readiness.

The native build listener creates a separate authenticated reconciliation job. Its read-only helper checks the original private version-2 finished/failed manifest, empty closed-child list, absent original worker, exact early output plan, original source owner and frozen revision, absent source lane lock, absent compiler/package paths, empty or absent reserved output directory, and absent sealed host release. Scoped process and open-file checks must prove no original worker, source operation or job-file consumer remains. Missing, retained, live or ambiguous evidence fails the inspection and preserves the original quarantine. No files, refs, packages, leases or devices are changed by the helper.

The helper is accepted only as an execute-build child of the selected canonical Mac build listener. The receipt binds that listener's source, PID, process birth and original private handoff ticket to the currently authenticated qualified build/command pair. The backend rechecks the exact expired original job revision/source and consumes fresh evidence. It removes the private ticket before persisting or projecting the receipt. The sole terminal outcome for the original build is **failed**; the old attempt is never replayed or marked successful.

Host CD records that failed original and can create a separate normal build for a fresh admitted desired revision. For the same source/admission, the existing explicit later policy revision remains required. Existing canary, signature, installer admission, production and acceptance gates remain in force.

Adopt the reviewed native helper/listeners before publishing the matching Worker control, then use the normal authenticated Pipeline UI action. Do not directly mutate the original job or replay an expired lease.
