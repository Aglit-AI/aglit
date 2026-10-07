/** Approved existing-record updates; role-scoped availability does not grant mutation authority. */
export const BACKFILL_SKILL = {
  "id": "aglit_backfill",
  "name": "aglit-backfill",
  "description": "Apply approved prompt, schedule or configuration changes to existing Aglit device records, preserving concurrent edits and verifying live behavior.",
  "kind": "general" as const,
  "tags": [
    "engineering",
    "managed",
    "backfill",
    "aglit",
    "skill"
  ],
  "agentIds": [
    "aglit-mike-agent",
    "aglit-agle-agent",
    "aglit-eglit-agent",
    "aglit-miki-agent"
  ],
  "content": "\n# Backfill existing records\n\nUse for explicitly scoped existing records; changing a seed, source commit or skill catalog does not update live device records. The manager owns scope and acceptance; an authorized IC may execute the approved patch. This skill grants no new access, deployment, account or messaging permission.\n\n1. Resolve the exact device, owning agent and canonical record IDs through supported tools. Read newest direct user instructions and current runtime schema. Keep unrelated records, retired/paused work, recipients and permissions outside the patch.\n2. Read the complete current target fields and revision. Save an owner-private original backup with ID, revision, hash and restore path. Dry-run a minimal field diff against approved desired values; retain concurrent user edits. If desired values already match, report a no-op without changing timestamps or launching work.\n3. Prefer supported updates. When an exact-row transaction is authorized and needed, require the expected revision/hash, update only named fields atomically, and abort on conflict or missing/duplicate targets. Do not bypass runtime validation with raw storage writes. Re-read and re-plan after a conflict; never replay an ambiguous non-idempotent operation.\n4. Apply the scoped patch and independently read it back. Verify unchanged identity, ownership, status, title, recipients, access, unrelated triggers and execution metadata. Record changed fields and their hash; do not confuse acknowledgement with persistence.\n5. Validate the consumer: resolve/load referenced skills in the real owning role/session; verify scheduler next-run and actual occurrence in the same chat for cadence changes. A 30-minute cron is not working if the persistent-report contract rejects it; two hourly triggers are ineffective when only the first is consumed. Leave unsupported fields unchanged, complete independent compatible fields, and name the exact owner/repair gate.\n6. Version the approved template/patch and skill through the existing review lane. Keep the private original outside Git. Rollback only the fields this backfill changed, with a fresh conflict check, then verify readback/consumer behavior. Preserve newer user edits and prior valid configuration.\n\nReturn original/desired/saved hashes, no-op or changed IDs, consumer evidence, owner/next action and exact remaining blocker. Do not create duplicate tasks, schedulers or execution runs to manufacture success.\n"
};
