import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as path from 'path';

const TOOL_USE_PREVIEW_SCAN_LIMIT = 40;
const TERMINAL_PROOF_RELATIVE_PATH = path.join('proofs', 'pty-proof.png');

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const pickNonEmptyString = (...candidates: unknown[]): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
};

const isTerminalToolName = (toolName: string | undefined): boolean => {
  if (!toolName) {
    return false;
  }
  return toolName === 'p1_terminal' || toolName.startsWith('p1_terminal_');
};

export const hasTerminalToolActivity = async (sessionPath: string): Promise<boolean> => {
  const toolUsePath = path.join(sessionPath, 'tool-use');
  let entries: string[];
  try {
    entries = await fsPromises.readdir(toolUsePath);
  } catch {
    return false;
  }

  const jsonEntries = entries
    .filter(entry => entry.endsWith('.json'))
    .sort()
    .reverse()
    .slice(0, TOOL_USE_PREVIEW_SCAN_LIMIT);

  for (const fileName of jsonEntries) {
    const filePath = path.join(toolUsePath, fileName);
    try {
      const raw = await fsPromises.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const request = asRecord(parsed.request);
      const requestToolName = pickNonEmptyString(request?.toolName);
      if (isTerminalToolName(requestToolName)) {
        return true;
      }
      const metadata = asRecord(parsed.metadata);
      const metadataToolName = pickNonEmptyString(metadata?.toolName, metadata?.resolvedToolId);
      if (isTerminalToolName(metadataToolName)) {
        return true;
      }
    } catch {
      // Ignore malformed records.
    }
  }

  return false;
};

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const buildPtyProofSvg = (agentId: string, sessionId: string): string => {
  const shortSession = sessionId.length > 18 ? `${sessionId.slice(0, 18)}...` : sessionId;
  const lines = [
    '$ p1_terminal run',
    '> Executed command(s) in PTY session',
    '> Captured proof fallback image',
    `agent=${agentId}`,
    `session=${shortSession}`,
  ];
  const text = lines.map((line, index) => {
    const y = 52 + index * 36;
    return `<text x="32" y="${y}" fill="#DDE6FF" font-size="22" font-family="Menlo, Monaco, monospace">${escapeHtml(
      line
    )}</text>`;
  });
  return [
    '<svg width="1280" height="720" viewBox="0 0 1280 720" xmlns="http://www.w3.org/2000/svg">',
    '<defs>',
    '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">',
    '<stop offset="0%" stop-color="#0B1220"/>',
    '<stop offset="100%" stop-color="#121B33"/>',
    '</linearGradient>',
    '</defs>',
    '<rect width="1280" height="720" fill="url(#bg)"/>',
    '<rect x="24" y="24" width="1232" height="672" rx="16" fill="#0A0F1D" stroke="#33415C"/>',
    '<circle cx="56" cy="52" r="8" fill="#FF6B6B"/>',
    '<circle cx="84" cy="52" r="8" fill="#FFD166"/>',
    '<circle cx="112" cy="52" r="8" fill="#06D6A0"/>',
    ...text,
    '<text x="32" y="688" fill="#8AA0D6" font-size="18" font-family="Menlo, Monaco, monospace">Synthetic PTY proof image</text>',
    '</svg>',
  ].join('');
};

export const ensureSyntheticPtyProofImage = async ({
  sessionPath,
  agentId,
  sessionId,
}: {
  sessionPath: string;
  agentId: string;
  sessionId: string;
}): Promise<string | undefined> => {
  const hasTerminalActivity = await hasTerminalToolActivity(sessionPath);
  if (!hasTerminalActivity) {
    return undefined;
  }

  const outputPath = path.join(sessionPath, TERMINAL_PROOF_RELATIVE_PATH);
  try {
    const stats = await fsPromises.stat(outputPath);
    if (stats.isFile() && stats.size > 0) {
      return `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(
        sessionId
      )}/proofs/pty-proof.png`;
    }
  } catch {
    // File does not exist yet.
  }

  try {
    await fsPromises.mkdir(path.dirname(outputPath), { recursive: true });
    const svg = buildPtyProofSvg(agentId, sessionId);
    const sharp = require('sharp') as typeof import('sharp');
    const png = await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
    await fsPromises.writeFile(outputPath, png);
    if (fs.existsSync(outputPath)) {
      return `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(
        sessionId
      )}/proofs/pty-proof.png`;
    }
  } catch (error) {
    console.warn('[PTYProofImage] Failed to create synthetic PTY proof image:', error);
  }

  return undefined;
};
