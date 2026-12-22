// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import type { Context } from 'hono';
import { isTeamInvitationId } from '@aglit-ai/types';
import { loadStaticChatTemplate } from '../../../../../packages/public-api/src/worker/remote-access/static-shell';

export async function invitationPage(c: Context<any>): Promise<Response> {
  if (!isTeamInvitationId(c.req.param('teamId') as string)) return Response.json({ error: 'Not Found' }, { status: 404 });
  // Public application code only. Invitation details and acceptance stay on
  // authenticated user-global APIs; never bootstrap an employee from this link.
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.html(await loadStaticChatTemplate(c.env, {
    allowViteDev: c.env.ENVIRONMENT === 'development',
  }));
}
