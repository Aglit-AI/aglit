# Hosted New build stage plans

The Public API New build endpoint accepts the two fixed hosted plans, `[default]`
and `[default, verify-production]`, for its existing Public API and Web targets.
The existing ordered Desktop plan remains required. Other stage lists remain
rejected.

This only aligns admission with the native queue's supported plans. Existing
operator/session and same-origin checks, exact failed occurrence and fresh master
binding, request ID idempotency, native-context exclusion and outstanding-retry
checks still apply. It does not replace an existing intent or admit another
generation after a completed fresh context.
