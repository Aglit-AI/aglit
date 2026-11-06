import { Hono, type MiddlewareHandler } from 'hono';
import type { WorkerEnvironment } from './user-management-worker';

export type ProjectChoice = { teamId: string; deviceId: string; employeeId: string; path: string; groupId?: string };
export function parseProjectChoice(raw: unknown): ProjectChoice | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  if (Object.keys(v).some(k => !['teamId','deviceId','employeeId','path','groupId'].includes(k))) return null;
  if (typeof v.teamId !== 'string' || v.teamId.length > 200 || /[\u0000\r\n]/.test(v.teamId)) return null;
  for (const key of ['deviceId','employeeId']) if (typeof v[key] !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(v[key] as string)) return null;
  if (typeof v.path !== 'string' || !v.path || v.path.length > 4096 || /[\u0000\r\n]/.test(v.path) || !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(v.path)) return null;
  if (v.groupId !== undefined && (typeof v.groupId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(v.groupId))) return null;
  return v as ProjectChoice;
}
const same = (a: ProjectChoice, b: ProjectChoice) => a.groupId && b.groupId ? a.groupId === b.groupId : a.deviceId === b.deviceId && a.employeeId === b.employeeId && a.path === b.path;
/** Private UI preferences in the existing account-preference store. Never grants filesystem access. */
export function createProjectPreferenceWorker(requireAuth: MiddlewareHandler) {
  const app = new Hono<WorkerEnvironment>();
  app.use('*', requireAuth);
  app.get('/me/project-preferences', async c => {
    const user = c.get('authenticatedUser');
    if (!user?.id) return c.json({error:'Unauthorized'},401);
    const teamId = c.req.query('teamId') ?? '';
    if (teamId.length > 200 || /[\u0000\r\n]/.test(teamId)) return c.json({error:'Invalid team'},400);
    if (!c.env.USER_OPENED_CHATS) return c.json({error:'Project preferences unavailable'},503);
    try {
      const saved = await c.env.USER_OPENED_CHATS.get('projects:v1:' + JSON.stringify([user.id,teamId]),'json');
      if (saved !== null && (!Array.isArray(saved) || saved.length > 20 || saved.some(v => !parseProjectChoice(v) || v.teamId !== teamId))) return c.json({error:'Invalid project preferences'},503);
      c.header('Cache-Control','private, no-store');
      return c.json({projects:saved ?? []});
    } catch { return c.json({error:'Project preferences unavailable'},503); }
  });
  app.post('/me/project-preferences', async c => {
    const user = c.get('authenticatedUser');
    if (!user?.id) return c.json({error:'Unauthorized'},401);
    const text = await c.req.text();
    if (text.length > 6000) return c.json({error:'Project preference too large'},400);
    let raw:unknown; try { raw = JSON.parse(text); } catch { return c.json({error:'Invalid project preference'},400); }
    const project = parseProjectChoice(raw);
    if (!project) return c.json({error:'Invalid project preference'},400);
    if (!c.env.USER_OPENED_CHATS) return c.json({error:'Project preferences unavailable'},503);
    try {
      const key = 'projects:v1:' + JSON.stringify([user.id,project.teamId]);
      const saved = await c.env.USER_OPENED_CHATS.get(key,'json');
      if (saved !== null && (!Array.isArray(saved) || saved.length > 20 || saved.some(v => !parseProjectChoice(v) || v.teamId !== project.teamId))) return c.json({error:'Invalid project preferences'},503);
      const projects = [project,...((saved ?? []) as ProjectChoice[]).filter(v => !same(project,v))].slice(0,20);
      await c.env.USER_OPENED_CHATS.put(key,JSON.stringify(projects));
      c.header('Cache-Control','private, no-store');
      return c.json({projects});
    } catch { return c.json({error:'Project preferences unavailable'},503); }
  });
  return app;
}
