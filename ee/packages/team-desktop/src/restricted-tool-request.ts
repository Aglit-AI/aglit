// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import type { Request, Response } from 'express';
import { getRestrictedTeamRole } from '../../../../packages/desktop-app/api/src/routers/remote-worker-api-gate';

const READ_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  p1_chat: ['get', 'list', 'search', 'list_pending_requests'],
  p1_task: ['get', 'list', 'get_active_count', 'list_runs', 'get_run'],
  p1_system: ['list_project_incidents'],
};

/** Keep the restricted user's tool inputs and execution context separate. */
function restrictedTeamReadToolRequest(body: { id?: unknown; params?: { name?: unknown; arguments?: unknown } }) {
  const name = body.params?.name;
  const input = body.params?.arguments;
  if (typeof name !== 'string' || !input || typeof input !== 'object' || Array.isArray(input)) return;
  const args = input as Record<string, unknown>;
  const action = args.action;
  if (typeof action !== 'string') return;

  if (!Object.hasOwn(READ_ACTIONS, name) || !READ_ACTIONS[name].includes(action)) return;

  const readArgs = { ...args };
  delete readArgs.x_aglit_ai_approval_request;
  delete readArgs.x_aglit_ai_risk_score;
  delete readArgs.requires_approval;

  return {
    jsonrpc: '2.0',
    id: body.id,
    method: 'tools/call',
    params: { name, arguments: readArgs },
    _meta: { persistExecution: false },
  };
}

export function admitRestrictedTeamReadToolRequest(req: Request, res: Response): boolean {
  if (!getRestrictedTeamRole(req)) return true;
  const admitted = req.body && restrictedTeamReadToolRequest(req.body);
  if (!admitted) {
    res.status(403).json({ error: 'team_role_forbidden' });
    return false;
  }
  req.body = admitted;
  return true;
}
