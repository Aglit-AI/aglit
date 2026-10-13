# Impersonation cookie mutations

`requireAuth` treats `aglit_spoof_token` cookies as ambient credentials. For
POST, PUT, PATCH, DELETE and other unsafe methods, the request must also present
the actor's valid signed session in `aglit_session_id` or
`x-aglit-public-chat-session`, plus `X-AGLIT-CSRF` for that session.

The validated session must match the spoof record's actor user ID and email.
Its canonical session ID, or its exact verified signed value, must match the
record's `actorSessionId`. This supports both stored binding formats without
treating an unsigned session ID as a credential. An unrelated actor session,
including another session for the same person, cannot authorize the mutation.

Missing, expired, mismatched or unbound actor sessions and missing/incorrect
CSRF tokens return 403 before the handler. Actor-session verification outages
return 503 with `Retry-After: 1`; they do not fall back to another identity.
Successful requests retain the actor, impersonated subject and verified actor
session/CSRF in the authentication context.

Compatibility is deliberate: unbound legacy impersonation cookies remain
usable for GET/HEAD reads but cannot mutate. Explicit `Authorization: Bearer
aglit_spoof_…` requests retain their existing nonambient token behavior. This
change does not change spoof-token issuance or the separately scoped remote
request middleware.

The focused `spoof-cookie-security.test.ts` suite exercises real `requireAuth`
with synthetic signed actor sessions and stored spoof tokens. It checks denial
before handlers, binding formats, actor identity, session headers, outages and
the retained bearer/read flows; it uses no production credentials or network.
