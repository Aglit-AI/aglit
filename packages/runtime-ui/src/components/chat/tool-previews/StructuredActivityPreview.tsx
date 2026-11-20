import type { ReactNode } from 'react';

type Data = Record<string, unknown>;
const record = (value: unknown): Data | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Data : null;
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const rows = (value: unknown): Data[] => Array.isArray(value)
  ? value.map(record).filter((item): item is Data => !!item) : [];
const number = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const label = (value: unknown) => text(value).replace(/[_-]+/gu, ' ');
const basename = (value: unknown) => text(value).split(/[\\/]/u).pop() || 'PDF document';

/** Decode recorded native, MCP and persisted results without inventing missing fields. */
export function readActivityResult(value: unknown, depth = 0): Data | null {
  if (depth > 10 || value == null) return null;
  if (typeof value === 'string') {
    const payload = value.trim().replace(/^Tool execution successful:\s*/u, '')
      .replace(/\s*\[Tool Execution ID: [^\]]+\]\s*$/u, '');
    try { return readActivityResult(JSON.parse(payload), depth + 1); } catch { return null; }
  }
  if (Array.isArray(value)) {
    for (const item of value) { const found = readActivityResult(item, depth + 1); if (found) return found; }
    return null;
  }
  const data = record(value);
  if (!data) return null;
  if (['goal', 'conversations', 'employees', 'devices', 'pdfPath', 'pageCount', 'applied'].some(key => key in data)) return data;
  for (const key of ['structuredContent', 'result', 'content', 'text', 'output']) {
    const found = readActivityResult(data[key], depth + 1);
    if (found) return found;
  }
  return null;
}

function Body({ title, children }: { title: string; children: ReactNode }) {
  return <section aria-label={title} className="min-w-0 text-[10px] leading-[14px]">
    <div className="max-h-36 space-y-2 overflow-y-auto break-words">{children}</div>
  </section>;
}
function Badge({ children }: { children: ReactNode }) {
  return <span className="inline-flex rounded border border-neutral-200 bg-neutral-100 px-1.5 py-0.5 text-[9px] capitalize text-neutral-600">{children}</span>;
}
function Metric({ name, value }: { name: string; value: string }) {
  return <div><dt className="text-[9px] text-muted-foreground">{name}</dt><dd className="mt-0.5 font-medium tabular-nums">{value}</dd></div>;
}

export function GoalPreview({ args, result, response }: { args: Data; result: unknown; response: boolean }) {
  const data = readActivityResult(result);
  const goal = record(data?.goal);
  const objective = text(response ? goal?.objective : args.objective);
  const tokens = number(goal?.tokensUsed);
  const budget = number(response ? goal?.tokenBudget : args.token_budget);
  const seconds = number(goal?.timeUsedSeconds);
  const status = label(response ? goal?.status : args.status);
  const remaining = number(record(data?.remainingTokens)?.remaining) ?? number(data?.remainingTokens);
  return <Body title="Goal">
    <div className="flex flex-wrap items-center gap-2">
      {!response ? <span className="text-[11px] font-semibold">{objective ? 'Create goal' : status ? 'Update goal' : 'Read goal'}</span> : null}
      {status ? <Badge>{status}</Badge> : null}
    </div>
    {objective ? <p className="text-[11px] leading-4">{objective}</p>
      : <p className="text-muted-foreground">{response ? goal ? 'Objective unavailable.' : data?.goal === null ? 'No active goal.' : 'Goal details unavailable.' : status ? 'Set the goal status to ' + status + '.' : 'Read the current objective, status and recorded usage.'}</p>}
    {(tokens !== null || budget !== null || seconds !== null) ? <dl className="grid grid-cols-3 gap-2 border-t border-border/60 pt-2">
      {tokens !== null ? <Metric name="Tokens used" value={tokens.toLocaleString()} /> : null}
      {budget !== null ? <Metric name="Token budget" value={budget.toLocaleString()} /> : null}
      {seconds !== null ? <Metric name="Elapsed" value={seconds < 60 ? Math.round(seconds) + ' sec' : Math.round(seconds / 60) + ' min'} /> : null}
    </dl> : null}
    {tokens !== null && budget !== null && budget > 0 ? <div>
      <div role="progressbar" aria-label="Token budget used" aria-valuemin={0} aria-valuemax={budget} aria-valuenow={Math.min(tokens, budget)} className="h-1.5 overflow-hidden rounded bg-neutral-200">
        <div className="h-full bg-neutral-600" style={{ width: Math.min(100, tokens / budget * 100) + '%' }} />
      </div>
      <p className="mt-1 text-muted-foreground">{Math.round(tokens / budget * 100)}% of token budget used{remaining !== null ? ' · ' + remaining.toLocaleString() + ' remaining' : ''}</p>
    </div> : null}
  </Body>;
}

export function PendingRequestsPreview({ result }: { result: unknown }) {
  const data = readActivityResult(result);
  const chats = rows(data?.conversations);
  const requests = chats.flatMap(chat => rows(chat.pendingApprovals).filter(item => item.status === 'pending').map(item => ({ chat, item })));
  if (!data) return <Body title="Pending requests"><p>Pending-request details unavailable.</p></Body>;
  const approvals = requests.filter(({ item }) => item.type === 'tool').length;
  return <Body title="Pending requests">
    <p className="font-medium">{requests.length ? requests.length + ' pending · ' + chats.length + (chats.length === 1 ? ' chat' : ' chats') : 'No pending requests in the checked chats.'}</p>
    {requests.length ? <p className="text-muted-foreground">{approvals} tool {approvals === 1 ? 'approval' : 'approvals'} · {requests.length - approvals} {requests.length - approvals === 1 ? 'question or other request' : 'questions or other requests'}</p> : null}
    {requests.slice(0, 6).map(({ chat, item }, index) => <article key={index} className="rounded border border-border/70 bg-muted/20 p-2">
      <div className="mb-1 flex flex-wrap items-center gap-2"><span className="font-medium">{text(chat.title) || 'Chat ' + (chats.indexOf(chat) + 1)}</span><Badge>{item.type === 'tool' ? 'Approval' : 'Question'}</Badge></div>
      <p>{text(item.approvalRequest) || text(item.message) || text(item.question) || 'Open the original request for details.'}</p>
    </article>)}
    {requests.length > 6 ? <p className="text-muted-foreground">{requests.length - 6} more requests in Response.</p> : null}
    {requests.length ? <p className="text-muted-foreground">Decisions stay in the original request.</p> : null}
  </Body>;
}

export function DeviceDiscoveryPreview({ result }: { result: unknown }) {
  const data = readActivityResult(result);
  const employees = rows(data?.employees);
  const devices: Data[] = [...rows(data?.devices), ...employees.flatMap(employee => rows(employee.devices).map(device => ({ ...device, ownerName: employee.name })))];
  return <Body title="Discovered devices">
    <p className="font-medium">{devices.length ? devices.length + ' devices reported' : data ? 'No devices reported.' : 'Device details unavailable.'}</p>
    {devices.slice(0, 8).map((device, index) => <article key={index} className="rounded border border-border/70 bg-muted/20 p-2">
      <div className="flex flex-wrap items-center gap-2"><span className="text-[11px] font-semibold">{[text(device.ownerName), text(device.displayName) || 'Device'].filter(Boolean).join(' · ')}</span><Badge>{label(device.availability) || 'Availability unknown'}</Badge></div>
      <p className="mt-1 text-muted-foreground">{[({ ios: 'iOS', mac: 'macOS', win: 'Windows', android: 'Android' } as Record<string, string>)[text(device.platform)] || label(device.platform), label(device.kind)].filter(Boolean).join(' · ')}</p>
      {Array.isArray(device.capabilityLabels) && device.capabilityLabels.length ? <p className="mt-1 text-muted-foreground">{device.capabilityLabels.filter(value => typeof value === 'string').join(' · ')}</p> : null}
    </article>)}
    {devices.length > 8 ? <p className="text-muted-foreground">{devices.length - 8} more devices in Response.</p> : null}
    {data?.partial === true || rows(data?.unavailable_devices).length ? <p className="text-amber-700">Partial results. Some computers could not be reached.</p> : null}
  </Body>;
}

export function PdfResultPreview({ args, result, response }: { args: Data; result: unknown; response: boolean }) {
  const data = readActivityResult(result);
  const action = text(args.action) || text(data?.action);
  const fields = rows(data?.fields);
  const applied = rows(data?.applied);
  const matches = rows(data?.matches);
  const entries = action === 'fill' ? applied : action === 'match_coordinates' ? matches : fields;
  const pages = number(data?.pageCount);
  return <Body title="PDF tool result">
    <p className="text-[11px] font-semibold">{basename(data?.outputPath ?? data?.pdfPath ?? args.pdfPath)}</p>
    {!response ? <p className="text-muted-foreground">{action === 'fill' ? 'Fill the requested form fields.' : action === 'render_page' ? 'Render page ' + String(args.page ?? '') + '.' : action === 'match_coordinates' ? 'Find form fields at the selected position.' : 'Inspect pages and form fields.'}</p>
      : !data ? <p className="text-muted-foreground">Document details unavailable.</p> : <>
        <p className="text-muted-foreground">{action === 'fill' ? applied.length + ' changes applied' : action === 'render_page' ? 'Page ' + String(data.page ?? '?') + ' rendered' : action === 'match_coordinates' ? matches.length + ' matching fields' : (pages !== null ? pages + ' pages · ' : '') + (Array.isArray(data.fields) ? fields.length + ' fields returned' : 'Fields not requested')}</p>
        {entries.slice(0, 6).map((entry, index) => <div key={index} className="border-t border-border/60 pt-1.5">
          <p className="font-medium">{text(entry.name) || text(entry.fieldName) || 'Text overlay'}</p>
          <p className="text-muted-foreground">{[label(entry.type ?? entry.mode), number(entry.page) !== null ? 'Page ' + entry.page : '', entry.isReadOnly === true ? 'Read only' : ''].filter(Boolean).join(' · ')}</p>
        </div>)}
        {entries.length > 6 ? <p className="text-muted-foreground">{entries.length - 6} more entries in Response.</p> : null}
        {Array.isArray(data.warnings) ? data.warnings.filter((warning): warning is string => typeof warning === 'string').map((warning, index) => <p key={index} className="text-amber-700">{warning}</p>) : null}
      </>}
  </Body>;
}
