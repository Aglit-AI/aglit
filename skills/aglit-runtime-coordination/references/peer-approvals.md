# Agent approval feature flag

`AGLIT_AGENT_PEER_APPROVALS_ENABLED` controls approval decisions made through the existing signed `p1_employee` / `p1_task` boundary. Unset or `1` enables approvals by a different authorized teammate, including terminal deployments. `0` (or an invalid value) restores the existing assigned-manager policy for reversible file actions. The flag is backend configuration, not an agent tool argument.

The configured team, signed source device, persisted task/run/session bindings and original requester remain mandatory. Same-device/self approval, manual user input, stopped or held tasks, missing risk classification and stale approval ownership remain denied. Approval does not create task scope or authorize an unrequested release. Decisions retain the existing exact-approval audit record; its legacy `manager_employee_id` field records the verified source approver, without granting a manager role.

Flow: authenticated teammate -> existing signed employee boundary -> task/run/session authorization -> backend flag policy -> exact pending approval revalidation -> audited decision -> original paused execution resumes. Disabling the flag restores the manager relationship and routine-file/risk limits; it never removes authentication or task access checks.
