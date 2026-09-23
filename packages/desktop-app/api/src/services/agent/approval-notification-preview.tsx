import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 675;
const VISUAL_WIDTH = 700;

const normalizeText = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

const wrapText = (value: string, maxCharacters: number, maxLines: number): string[] => {
  const words = normalizeText(value)
    .split(' ')
    .filter(Boolean)
    .flatMap(word => word.match(new RegExp(`.{1,${maxCharacters}}`, 'g')) ?? []);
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

const textLines = (lines: string[], x: number, y: number, lineHeight: number) =>
  lines.map((line, index) =>
    createElement('tspan', { key: index, x, y: y + index * lineHeight }, line)
  );

type ApprovalCardProps = {
  agentName: string;
  displayName: string;
  actionLabel: string;
  approvalRequest: string;
  toolReason: string;
  toolArgs: string;
  hasVisual: boolean;
};

function ApprovalNotificationCard({
  agentName,
  displayName,
  actionLabel,
  approvalRequest,
  toolReason,
  toolArgs,
  hasVisual,
}: ApprovalCardProps) {
  const panelX = hasVisual ? VISUAL_WIDTH : 0;
  const contentX = panelX + 48;
  const contentWidth = CARD_WIDTH - panelX - 96;
  const titleLines = wrapText(approvalRequest, hasVisual ? 25 : 65, hasVisual ? 2 : 3);
  const commandLines = wrapText(toolArgs, hasVisual ? 34 : 80, hasVisual ? 4 : 3);
  const reasonLines = wrapText(toolReason, hasVisual ? 39 : 95, 2);
  const commandY = 204 + titleLines.length * 44 + 24;
  const commandHeight = commandLines.length ? 36 + commandLines.length * 29 : 0;
  const reasonY = commandY + commandHeight + 36;

  return (
    <svg
      width={CARD_WIDTH}
      height={CARD_HEIGHT}
      viewBox={`0 0 ${CARD_WIDTH} ${CARD_HEIGHT}`}
      xmlns="http://www.w3.org/2000/svg"
    >
      {hasVisual ? (
        <rect x={panelX} width={CARD_WIDTH - panelX} height={CARD_HEIGHT} fill="#fff" />
      ) : (
        <rect width={CARD_WIDTH} height={CARD_HEIGHT} rx="30" fill="#fff" />
      )}
      <rect x={contentX} y="49" width="42" height="42" rx="12" fill="#eff6ff" />
      <text
        x={contentX + 21}
        y="79"
        textAnchor="middle"
        fill="#2563eb"
        fontFamily="Arial, sans-serif"
        fontSize="29"
        fontWeight="700"
      >
        ?
      </text>
      <text
        x={contentX + 58}
        y="68"
        fill="#171717"
        fontFamily="Arial, sans-serif"
        fontSize="24"
        fontWeight="700"
      >
        {agentName} needs approval
      </text>
      <text x={contentX + 58} y="94" fill="#525252" fontFamily="Arial, sans-serif" fontSize="19">
        {displayName} · {actionLabel}
      </text>
      <line x1={contentX} y1="125" x2={contentX + contentWidth} y2="125" stroke="#e5e5e5" />
      <text
        x={contentX}
        y="164"
        fill="#737373"
        fontFamily="Arial, sans-serif"
        fontSize="18"
        fontWeight="700"
      >
        REQUEST
      </text>
      <text fill="#171717" fontFamily="Arial, sans-serif" fontSize="29" fontWeight="600">
        {textLines(titleLines, contentX, 204, 44)}
      </text>
      {commandLines.length > 0 && (
        <>
          <text
            x={contentX}
            y={commandY - 13}
            fill="#525252"
            fontFamily="Arial, sans-serif"
            fontSize="17"
            fontWeight="700"
          >
            TOOL REQUEST
          </text>
          <rect
            x={contentX}
            y={commandY}
            width={contentWidth}
            height={commandHeight}
            rx="12"
            fill="#0a0a0a"
          />
          <text fill="#e5e5e5" fontFamily="Menlo, monospace" fontSize={hasVisual ? 18 : 20}>
            {textLines(commandLines, contentX + 18, commandY + 36, 29)}
          </text>
        </>
      )}
      {reasonLines.length > 0 && (
        <>
          <text
            x={contentX}
            y={reasonY}
            fill="#737373"
            fontFamily="Arial, sans-serif"
            fontSize="17"
            fontWeight="700"
          >
            REASON
          </text>
          <text fill="#404040" fontFamily="Arial, sans-serif" fontSize="20">
            {textLines(reasonLines, contentX, reasonY + 31, 28)}
          </text>
        </>
      )}
      <line x1={contentX} y1="607" x2={contentX + contentWidth} y2="607" stroke="#e5e5e5" />
      <text x={contentX} y="641" fill="#737373" fontFamily="Arial, sans-serif" fontSize="17">
        Open the chat to review the full request and respond.
      </text>
    </svg>
  );
}

export const renderApprovalNotificationSvg = (input: ApprovalCardProps): string =>
  renderToStaticMarkup(createElement(ApprovalNotificationCard, input));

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
    const svg = Buffer.from(
      renderApprovalNotificationSvg({
        agentName: normalizeText(input.agentName) || 'Agent',
        displayName: normalizeText(input.displayName) || 'Tool',
        actionLabel: normalizeText(input.actionLabel) || 'Requested action',
        approvalRequest: normalizeText(input.approvalRequest),
        toolReason: normalizeText(input.toolReason),
        toolArgs: normalizeText(input.toolArgs),
        hasVisual: Boolean(sourcePath),
      })
    );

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
