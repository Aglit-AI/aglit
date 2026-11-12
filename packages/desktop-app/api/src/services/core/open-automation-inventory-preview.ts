import type { OpenAutomationNativeCall } from './open-automation-evidence';

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const label = (value: unknown): string | undefined => typeof value === 'string' && value.trim()
  ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 160) : undefined;

/** Read-only inventories have useful result cards without guessing a capture target.
 * Never expose arbitrary AX/DOM dumps, input arguments or URL query strings here. */
export function openAutomationInventoryPreview(call: OpenAutomationNativeCall): string | undefined {
  if (call.result.isError) return;
  const apps = call.backend === 'open-computer-use' && call.tool === 'list_apps';
  const tabs = call.backend === 'open-browser-use' && ['getTabs', 'getUserTabs'].includes(call.tool);
  if (!apps && !tabs) return;
  const content = Array.isArray(call.result.content) ? call.result.content : [];
  const text = content.filter(item => item?.type === 'text').map(item => item.text ?? '').join('\n');
  if (text.length > 256 * 1024) return;
  let items: unknown[] | undefined;
  try {
    const data = JSON.parse(text);
    items = Array.isArray(data) ? data : Array.isArray(data?.tabs) ? data.tabs : undefined;
  } catch {
    if (apps) items = text.split(/\r?\n/).flatMap(line => {
      const match = /^(.*?)\s+(?:—|--)\s+(.+?)\s+\[([^\]]*)\]$/.exec(line.trim());
      return match ? [{ displayName: match[1], isRunning: match[3].split(/,\s*/).includes('running') }] : [];
    });
  }
  if (!items) return;
  const rows = items.slice(0, 100).map(item => {
    const entry = record(item);
    const name = label(apps ? entry.displayName ?? entry.name : entry.title);
    if (!name) return undefined;
    return `• ${name}${apps && entry.isRunning === true ? ' · Running' : ''}`;
  }).filter((row): row is string => Boolean(row));
  return `${apps ? 'Applications' : 'Browser tabs'} (${items.length})${rows.length ? '\n' + rows.join('\n') : '\nNo visible entries'}`;
}
