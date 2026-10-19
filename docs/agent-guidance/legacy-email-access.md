# Established email-code accounts and legacy team access

The scoped legacy restoration added for Google identities also needs to recognize existing email-code identities. App Review uses an email-code account created on May 21, 2026. Its literal Demo grant survived in the policy, but the Google-only identity check rejected it, leaving the employee list empty and direct employee access forbidden.

The canonical email index must resolve to either a Google numeric ID or the existing email-code UUID format, and the registry record must match the indexed ID, exact email, expected provider, stable user ID, and creation before the October 15 policy cutoff. This does not create a new invitation or expand access to the whole team.

The original transactional restoration still requires an unmigrated literal grant and preserves its device list. Pending or revoked members override restoration. Explicit whole-team migration remains a separate reviewed invitation-and-acceptance flow. The no-device fixture has no literal grant and stays empty.

```mermaid
flowchart LR
  Login[Verified existing account] --> Index[Canonical email index and registry]
  Index --> Cutoff[Matching provider and pre-policy creation]
  Cutoff --> Grant[Original literal device grant]
  Grant --> Policy[Transactional scoped restoration]
  Policy --> Device[Only original authorized devices]
  Policy --> Audit[Durable restoration receipt]
```

After publication, verify the real reviewer login, nonempty authorized employee/device result, an allowed original Demo employee, and forbidden access to an unrelated team. Verify that the no-device account still has no devices. Signing in alone is not sufficient proof.
