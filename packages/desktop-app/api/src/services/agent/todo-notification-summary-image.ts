import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';

const escapeXml = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    character =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]!
  );

function wrap(text: string, width: number, limit: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.replace(/\s+/g, ' ').trim().slice(0, 1800).split(' ')) {
    for (let offset = 0; offset < word.length; offset += width) {
      const chunk = word.slice(offset, offset + width);
      if (line && line.length + chunk.length + 1 > width) {
        lines.push(line);
        line = '';
      }
      line = line ? `${line} ${chunk}` : chunk;
    }
  }
  if (line) lines.push(line);
  if (lines.length > limit)
    return [...lines.slice(0, limit - 1), `${lines[limit - 1].slice(0, width - 1)}…`];
  return lines;
}

/** A summary preview, never a replacement for proof or a fabricated screenshot. */
export async function renderTodoNotificationSummaryImage(input: {
  sessionPath: string;
  agentId: string;
  sessionId: string;
  todoId: string;
  todoContent: string;
  completionSummary: string;
}): Promise<string | undefined> {
  if (!input.todoContent.trim() || !input.completionSummary.trim()) return undefined;
  const name = `${createHash('sha256')
    .update(JSON.stringify([input.todoId, input.todoContent, input.completionSummary]))
    .digest('hex')}.png`;
  const output = path.join(input.sessionPath, 'notification-images', name);
  const title = wrap(input.todoContent, 32, 3);
  const summary = wrap(input.completionSummary, 42, 10);
  const text = (lines: string[], y: number, size: number, step: number, weight = 400) =>
    `<text x="48" y="${y}" font-family="Helvetica, Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="#171717">${lines.map((line, index) => `<tspan x="48" dy="${index ? step : 0}">${escapeXml(line)}</tspan>`).join('')}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="780" height="780"><rect width="780" height="780" rx="32" fill="#fbfbfc"/><text x="48" y="72" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="#525252">TODO COMPLETED</text>${text(title, 132, 36, 44, 600)}<path d="M48 ${160 + title.length * 44}h684" stroke="#dedee2"/><text x="48" y="${208 + title.length * 44}" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#737373">Completion summary</text>${text(summary, 252 + title.length * 44, 28, 34)}<text x="48" y="742" font-family="Helvetica, Arial, sans-serif" font-size="20" fill="#737373">Summary preview · no proof image attached</text></svg>`;
  await fs.promises.mkdir(path.dirname(output), { recursive: true, mode: 0o700 });
  await sharp(Buffer.from(svg)).png().toFile(output);
  await fs.promises.chmod(output, 0o600);
  return `/session-assets/${encodeURIComponent(input.agentId)}/${encodeURIComponent(input.sessionId)}/notification-images/${name}`;
}
