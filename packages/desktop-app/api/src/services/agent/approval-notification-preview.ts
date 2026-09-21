import fs from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 675;
const VISUAL_WIDTH = 700;

const escapeXml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const normalizeText = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

const wrapText = (value: string, maxCharacters: number, maxLines: number): string[] => {
  const words = normalizeText(value).split(' ').filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharacters) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = word;
    if (lines.length >= maxLines) break;
  }
  if (lines.length < maxLines && current) lines.push(current);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    lines[maxLines - 1] = `${lines[maxLines - 1].replace(/[.,;:!?]?$/, '')}…`;
  }
  return lines;
};

const textLines = (lines: string[], x: number, y: number, lineHeight: number): string =>
  lines
    .map(
      (line, index) => `<tspan x="${x}" y="${y + index * lineHeight}">${escapeXml(line)}</tspan>`
    )
    .join('');

const resolveScopedAssetPath = (input: {
  imageAssetUri?: string | null;
  agentId: string;
  sessionId: string;
  sessionPath: string;
}): string | null => {
  const uri = normalizeText(input.imageAssetUri);
  const match = uri.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
  if (!match) return null;
  try {
    const scope = decodeURIComponent(match[1]);
    const sessionId = decodeURIComponent(match[2]);
    const segments = match[3].split('/').map(segment => decodeURIComponent(segment));
    if (
      scope !== input.agentId ||
      sessionId !== input.sessionId ||
      segments.some(segment => !segment || segment === '.' || segment === '..')
    ) {
      return null;
    }
    const root = path.resolve(input.sessionPath);
    const candidate = path.resolve(root, ...segments);
    return candidate.startsWith(`${root}${path.sep}`) && fs.existsSync(candidate)
      ? candidate
      : null;
  } catch {
    return null;
  }
};

export async function createApprovalNotificationPreview(input: {
  agentId: string;
  sessionId: string;
  sessionPath: string;
  toolExecutionId: string;
  agentName: string;
  displayName: string;
  actionLabel?: string | null;
  approvalRequest: string;
  toolReason?: string | null;
  toolArgs?: string | null;
  sourceImageAssetUri?: string | null;
}): Promise<string | null> {
  try {
    const sourcePath = resolveScopedAssetPath({
      imageAssetUri: input.sourceImageAssetUri,
      agentId: input.agentId,
      sessionId: input.sessionId,
      sessionPath: input.sessionPath,
    });
    const hasVisual = Boolean(sourcePath);
    const panelX = hasVisual ? VISUAL_WIDTH : 0;
    const panelWidth = CARD_WIDTH - panelX;
    const contentX = panelX + 48;
    const contentWidth = panelWidth - 96;
    const titleLines = wrapText(input.approvalRequest, hasVisual ? 30 : 58, 4);
    const reason = normalizeText(input.toolReason);
    const detail = normalizeText(input.toolArgs);
    const detailLines = wrapText(reason || detail, hasVisual ? 42 : 82, 4);
    const actionLabel = normalizeText(input.actionLabel) || 'Requested action';
    const displayName = normalizeText(input.displayName) || 'Tool';
    const agentName = normalizeText(input.agentName) || 'Agent';
    const titleY = 208;
    const detailY = titleY + titleLines.length * 54 + 44;

    const svg = Buffer.from(`
      <svg width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#111827"/>
            <stop offset="1" stop-color="#020617"/>
          </linearGradient>
          <linearGradient id="fade" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0.62" stop-color="#020617" stop-opacity="0"/>
            <stop offset="1" stop-color="#020617" stop-opacity="1"/>
          </linearGradient>
        </defs>
        ${hasVisual ? '' : '<rect width="1200" height="675" rx="36" fill="url(#bg)"/>'}
        ${hasVisual ? `<rect x="0" y="0" width="${VISUAL_WIDTH}" height="675" fill="url(#fade)"/>` : ''}
        <rect x="${panelX}" y="0" width="${panelWidth}" height="675" fill="#020617" fill-opacity="${hasVisual ? '0.97' : '0.74'}"/>
        <rect x="${contentX}" y="48" width="44" height="44" rx="12" fill="#2563eb"/>
        <path d="M${contentX + 13} ${70}l7 7 13-15" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
        <text x="${contentX + 60}" y="70" fill="#f8fafc" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="25" font-weight="700">${escapeXml(agentName)} needs approval</text>
        <text x="${contentX + 60}" y="96" fill="#94a3b8" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="18">${escapeXml(displayName)} · ${escapeXml(actionLabel)}</text>
        <line x1="${contentX}" y1="126" x2="${contentX + contentWidth}" y2="126" stroke="#334155" stroke-width="1"/>
        <text fill="#f8fafc" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="38" font-weight="700">${textLines(titleLines, contentX, titleY, 54)}</text>
        ${
          detailLines.length
            ? `<text x="${contentX}" y="${detailY - 28}" fill="#60a5fa" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="17" font-weight="700" letter-spacing="1.2">WHY THIS IS NEEDED</text>
               <text fill="#cbd5e1" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="22">${textLines(detailLines, contentX, detailY, 32)}</text>`
            : ''
        }
        <rect x="${contentX}" y="581" width="${Math.min(170, contentWidth)}" height="48" rx="24" fill="#2563eb"/>
        <text x="${contentX + 85}" y="612" text-anchor="middle" fill="#fff" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="19" font-weight="700">Approve</text>
        <rect x="${contentX + 186}" y="581" width="${Math.min(150, Math.max(0, contentWidth - 186))}" height="48" rx="24" fill="#172033" stroke="#475569"/>
        <text x="${contentX + 261}" y="612" text-anchor="middle" fill="#e2e8f0" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="19" font-weight="700">Reject</text>
      </svg>
    `);

    const base = sourcePath
      ? await sharp(sourcePath)
          .resize(VISUAL_WIDTH, CARD_HEIGHT, { fit: 'cover', position: 'attention' })
          .png()
          .toBuffer()
      : await sharp({
          create: {
            width: CARD_WIDTH,
            height: CARD_HEIGHT,
            channels: 4,
            background: '#020617',
          },
        })
          .png()
          .toBuffer();

    const outputDirectory = path.join(input.sessionPath, 'approval-notifications');
    await fs.promises.mkdir(outputDirectory, { recursive: true });
    const safeExecutionId = input.toolExecutionId.replace(/[^a-zA-Z0-9_-]/g, '-');
    const fileName = `approval-${safeExecutionId}.png`;
    const outputPath = path.join(outputDirectory, fileName);
    await sharp(base)
      .extend(
        sourcePath
          ? { top: 0, bottom: 0, left: 0, right: CARD_WIDTH - VISUAL_WIDTH, background: '#020617' }
          : { top: 0, bottom: 0, left: 0, right: 0, background: '#020617' }
      )
      .composite([{ input: svg, left: 0, top: 0 }])
      .png({ compressionLevel: 9 })
      .toFile(outputPath);

    return `/session-assets/${encodeURIComponent(input.agentId)}/${encodeURIComponent(input.sessionId)}/approval-notifications/${encodeURIComponent(fileName)}`;
  } catch (error) {
    console.warn(
      '[approval-notification-preview] Failed to render approval notification image:',
      error instanceof Error ? error.message : error
    );
    return null;
  }
}
