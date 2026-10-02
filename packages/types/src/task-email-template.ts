import { buildAglitEmailLogoHtml } from './html-templates';

/** Shared presentation only. Callers retain authorization, recipient and delivery ownership. */
export interface AglitTaskEmailTemplateOptions {
  agentName?: string;
  headline?: string;
  subject?: string;
  auditUrl?: string | null;
  auditLabel?: string | null;
  workspaceUrl?: string | null;
  replyToEmail?: string;
  followUpSuggestions?: string[];
  sharedDemoAccount?: boolean;
  continueConversation?: boolean;
}
const DEFAULT_EMAIL_RENDER_MAX_WIDTH_PX = 640;
const DEFAULT_EMAIL_CARD_CONTENT_MAX_WIDTH_PX = 560;
const UPGRADE_PLAN_URL = 'https://aglit.ai/#upgrade-plan';
function toNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/g, '\n');
}
function normalizeEmailCtaPhrases(phrases?: string[]): string[] {
  return Array.from(
    new Map(
      (phrases ?? [])
        .filter(p => typeof p === 'string' && p.trim())
        .map(p => [p.trim().toLowerCase(), p.trim()])
    ).values()
  ).slice(0, 4);
}
function buildEmailHeaderBrandImage(agentLabel: string): string {
  return `<span class="email-logo-wrap" style="display:inline-block;line-height:0;">${buildAglitEmailLogoHtml({ alt: agentLabel.replace(/[\r\n]+/g, ' ').trim(), width: 44, height: 44, style: 'display:block;width:44px;height:44px;object-fit:contain;border-radius:12px;' })}</span>`;
}
function extractHtmlAttribute(tag: string, attributeName: string): string | null {
  const quoted = tag.match(new RegExp(`${attributeName}\\s*=\\s*([\"'])(.*?)\\1`, 'i'));
  if (quoted?.[2]) {
    const trimmed = quoted[2].trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  const unquoted = tag.match(new RegExp(`${attributeName}\\s*=\\s*([^\\s>]+)`, 'i'));
  if (unquoted?.[1]) {
    const trimmed = unquoted[1].trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function normalizeInlineImageMarkup(value: string): string {
  return value.replace(/<img\b[^>]*>/gi, tag => {
    const src = extractHtmlAttribute(tag, 'src');
    if (!src) {
      return '';
    }
    const alt = extractHtmlAttribute(tag, 'alt') ?? 'Image';
    return `![${alt}](${src})`;
  });
}

export function markdownToAglitEmailText(markdown: string): string {
  const normalized = normalizeLineEndings(normalizeInlineImageMarkup(markdown));
  return normalized
    .replace(/```([\s\S]*?)```/g, (_, code: string) => `\n${code.trim()}\n`)
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt: string, src: string) => {
      const label = alt?.trim() ? alt.trim() : 'Image';
      return `${label}: ${src}`;
    })
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function buildMailtoHref(toEmail: string, subject: string, body: string): string {
  const params = new URLSearchParams();
  const normalizedSubject = toNonEmptyString(subject);
  const normalizedBody = toNonEmptyString(body);
  if (normalizedSubject) {
    params.set('subject', normalizedSubject);
  }
  if (normalizedBody) {
    params.set('body', normalizedBody);
  }
  const query = params.toString();
  return query ? `mailto:${toEmail}?${query}` : `mailto:${toEmail}`;
}

function replaceLocalMarkdownImages(markdown: string): string {
  return markdown.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt: string, rawSrc: string) => {
    const src = rawSrc.trim();
    if (/^(https?:\/\/|cid:)/i.test(src)) {
      return `![${alt}](${src})`;
    }
    const label = alt?.trim() ? alt.trim() : 'Image';
    return `[${label}](${src})`;
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInlineMarkdown(value: string): string {
  let html = escapeHtml(value);
  html = html.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt: string, src: string) => {
    const trimmedSrc = src.trim();
    const safeAlt = escapeHtml(alt?.trim() || 'Image');
    if (/^(https?:\/\/|cid:)/i.test(trimmedSrc)) {
      return `<img src="${escapeHtml(trimmedSrc)}" alt="${safeAlt}" />`;
    }
    return `<a href="${escapeHtml(trimmedSrc)}">${safeAlt}</a>`;
  });
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label: string, href: string) => {
    return `<a href="${escapeHtml(href.trim())}">${escapeHtml(label.trim())}</a>`;
  });
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  html = html.replace(/_([^_]+)_/g, '<em>$1</em>');
  return html;
}

function renderMarkdownTable(lines: string[]): string | null {
  if (lines.length < 2) {
    return null;
  }
  const divider = lines[1].trim();
  if (!/^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(divider)) {
    return null;
  }

  const parseRow = (line: string): string[] =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map(cell => renderInlineMarkdown(cell.trim()));

  const headerCells = parseRow(lines[0]);
  const bodyRows = lines.slice(2).map(parseRow);
  return [
    '<table>',
    '<thead><tr>',
    ...headerCells.map(cell => `<th>${cell}</th>`),
    '</tr></thead>',
    '<tbody>',
    ...bodyRows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`),
    '</tbody>',
    '</table>',
  ].join('');
}

function renderMarkdownBlocks(markdown: string): string {
  const normalized = normalizeLineEndings(
    replaceLocalMarkdownImages(normalizeInlineImageMarkup(markdown))
  ).trim();
  if (!normalized) {
    return '';
  }

  const lines = normalized.split('\n');
  const blocks: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const rawLine = lines[index];
    const line = rawLine.trim();

    if (!line) {
      index += 1;
      continue;
    }

    if (line.startsWith('```')) {
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith('```')) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) {
        index += 1;
      }
      blocks.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch?.[2]) {
      const level = Math.min(6, headingMatch[1].length);
      blocks.push(`<h${level}>${renderInlineMarkdown(headingMatch[2].trim())}</h${level}>`);
      index += 1;
      continue;
    }

    const tableCandidate: string[] = [];
    let tableIndex = index;
    while (
      tableIndex < lines.length &&
      lines[tableIndex].includes('|') &&
      lines[tableIndex].trim()
    ) {
      tableCandidate.push(lines[tableIndex]);
      tableIndex += 1;
    }
    const renderedTable = renderMarkdownTable(tableCandidate);
    if (renderedTable) {
      blocks.push(renderedTable);
      index = tableIndex;
      continue;
    }

    if (/^\s*[-*+]\s+/.test(rawLine)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*[-*+]\s+/, ''));
        index += 1;
      }
      blocks.push(
        `<ul>${items.map(item => `<li>${renderInlineMarkdown(item.trim())}</li>`).join('')}</ul>`
      );
      continue;
    }

    if (/^\s*\d+\.\s+/.test(rawLine)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*\d+\.\s+/, ''));
        index += 1;
      }
      blocks.push(
        `<ol>${items.map(item => `<li>${renderInlineMarkdown(item.trim())}</li>`).join('')}</ol>`
      );
      continue;
    }

    const paragraphLines: string[] = [];
    while (index < lines.length && lines[index].trim()) {
      if (
        lines[index].trim().startsWith('```') ||
        /^(#{1,6})\s+/.test(lines[index].trim()) ||
        /^\s*[-*+]\s+/.test(lines[index]) ||
        /^\s*\d+\.\s+/.test(lines[index])
      ) {
        break;
      }
      paragraphLines.push(lines[index].trim());
      index += 1;
    }
    blocks.push(`<p>${renderInlineMarkdown(paragraphLines.join(' '))}</p>`);
  }

  return blocks.join('\n');
}

export function renderAglitTaskEmail(
  markdown: string,
  options: AglitTaskEmailTemplateOptions = {}
): string {
  const body = renderMarkdownBlocks(markdown);
  const auditUrl = toNonEmptyString(options.auditUrl);
  const auditLabel = toNonEmptyString(options.auditLabel) ?? 'Audit';
  const workspaceUrl = toNonEmptyString(options.workspaceUrl);
  const auditHref = auditUrl;
  const workspaceHref = workspaceUrl;
  const agentLabel = toNonEmptyString(options.agentName) ?? 'Assistant';
  const cardRailOpen = `<div class="email-card-rail" style="width:100%;max-width:${DEFAULT_EMAIL_RENDER_MAX_WIDTH_PX}px;margin:0 auto;">`;
  const cardRailClose = '</div>';
  const cardInnerOpen = `<div class="email-card-inner" style="width:100%;max-width:${DEFAULT_EMAIL_CARD_CONTENT_MAX_WIDTH_PX}px;margin:0 auto;text-align:left;">`;
  const cardInnerClose = '</div>';
  const responseCardOpen =
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="email-card" style="width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:18px;padding:28px;">';
  const infoCardOpen =
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="email-card" style="width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:18px;padding:20px 24px;">';
  const responseHeaderHtml = [
    '<div style="font-size:14px;line-height:20px;font-weight:700;color:#0f172a;margin:0 0 14px;">',
    `${escapeHtml(options.headline ?? `${agentLabel} responded:`)}`,
    '</div>',
  ].join('');
  const actionCtaHtml =
    auditHref || workspaceHref
      ? [
          '<tr>',
          '<td style="padding-top:24px;padding-bottom:8px;">',
          cardInnerOpen,
          '<div style="font-size:0;line-height:0;">',
          ...(auditHref
            ? [
                `<a href="${escapeHtml(auditHref)}" style="display:inline-block;background:#0f172a;color:#ffffff;text-decoration:none;font-size:14px;line-height:20px;font-weight:600;padding:12px 20px;border-radius:999px;border:1px solid #0f172a;margin:0 8px 8px 0;">${escapeHtml(auditLabel)}</a>`,
              ]
            : []),
          ...(workspaceHref
            ? [
                `<a href="${escapeHtml(workspaceHref)}" style="display:inline-block;background:#ffffff;color:#0f172a;text-decoration:none;font-size:14px;line-height:20px;font-weight:600;padding:12px 20px;border-radius:999px;border:1px solid #0f172a;margin:0 8px 8px 0;">View Workspace</a>`,
              ]
            : []),
          '</div>',
          cardInnerClose,
          '</td>',
          '</tr>',
        ].join('')
      : '';
  const examplePhrases = normalizeEmailCtaPhrases(options.followUpSuggestions);
  const useDemoAccountNotice = options.sharedDemoAccount !== false;
  const examplePhraseHtml =
    examplePhrases.length > 0
      ? [
          '<tr>',
          '<td style="padding-top:0;">',
          cardInnerOpen,
          '<div style="font-size:13px;line-height:18px;font-weight:600;color:#475569;margin-bottom:12px;">Try asking next</div>',
          '<div style="font-size:0;line-height:0;">',
          examplePhrases
            .map(phrase =>
              options.replyToEmail
                ? `<a href="${escapeHtml(buildMailtoHref(options.replyToEmail ?? '', options.subject ?? '', phrase))}" style="display:inline-block;vertical-align:top;margin:0 8px 8px 0;background:#f8fafc;color:#0f172a;text-decoration:none;font-size:13px;line-height:18px;font-weight:500;padding:10px 14px;border-radius:12px;border:1px solid #cbd5e1;">&quot;${escapeHtml(phrase)}&quot;</a>`
                : `<div style="padding:10px 14px;background:#f8fafc;border-radius:12px;margin-bottom:8px;color:#0f172a;">${escapeHtml(phrase)}</div>`
            )
            .join(''),
          '</div>',
          cardInnerClose,
          '</td>',
          '</tr>',
        ].join('')
      : '';
  const warningHtml = [
    '<tr>',
    `<td class="email-footnote" style="padding-top:${examplePhrases.length > 0 ? 18 : 0}px;font-size:12px;line-height:18px;color:#64748b;">`,
    cardInnerOpen,
    options.continueConversation
      ? 'Reply to this email to send a follow-up and continue the same conversation. '
      : 'Reply to this email to follow up. ',
    useDemoAccountNotice ? 'This is a shared demo account. ' : '',
    'Please avoid sending passwords, secrets, regulated data, or other sensitive information. ',
    `<a href="${escapeHtml(UPGRADE_PLAN_URL)}" style="color:#1d4ed8;text-decoration:underline;">Upgrade your plan</a>`,
    ' for company-grade security and private deployments.',
    cardInnerClose,
    '</td>',
    '</tr>',
  ].join('');
  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="UTF-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    '<style>',
    '@media (prefers-color-scheme: dark) {',
    '  .email-bg { background: #0f172a !important; }',
    '  .email-card { background: #111827 !important; border-color: #1e293b !important; }',
    '  .email-title, .email-content h1, .email-content h2, .email-content h3, .email-content h4, .email-content h5, .email-content h6 { color: #f8fafc !important; }',
    '  .email-subcopy, .email-footnote, .email-content p, .email-content li, .email-content td, .email-content th { color: #cbd5e1 !important; }',
    '  .email-content pre { background: #020617 !important; color: #e2e8f0 !important; }',
    '  .email-content table, .email-content th, .email-content td { border-color: #334155 !important; }',
    '  .email-content th { background: #0f172a !important; }',
    '  .email-content blockquote { border-left-color: #334155 !important; color: #94a3b8 !important; }',
    '  .email-logo-light { display: none !important; }',
    '  .email-logo-dark { display: block !important; }',
    '}',
    '[data-ogsc] .email-bg { background: #0f172a !important; }',
    '[data-ogsc] .email-card { background: #111827 !important; border-color: #1e293b !important; }',
    '[data-ogsc] .email-title, [data-ogsc] .email-content h1, [data-ogsc] .email-content h2, [data-ogsc] .email-content h3, [data-ogsc] .email-content h4, [data-ogsc] .email-content h5, [data-ogsc] .email-content h6 { color: #f8fafc !important; }',
    '[data-ogsc] .email-subcopy, [data-ogsc] .email-footnote, [data-ogsc] .email-content p, [data-ogsc] .email-content li, [data-ogsc] .email-content td, [data-ogsc] .email-content th { color: #cbd5e1 !important; }',
    '[data-ogsc] .email-content pre { background: #020617 !important; color: #e2e8f0 !important; }',
    '[data-ogsc] .email-content table, [data-ogsc] .email-content th, [data-ogsc] .email-content td { border-color: #334155 !important; }',
    '[data-ogsc] .email-content th { background: #0f172a !important; }',
    '[data-ogsc] .email-content blockquote { border-left-color: #334155 !important; color: #94a3b8 !important; }',
    '[data-ogsc] .email-logo-light { display: none !important; }',
    '[data-ogsc] .email-logo-dark { display: block !important; }',
    '.email-logo-light { display: block; }',
    '.email-logo-dark { display: none; }',
    '.email-content p{margin:0 0 16px;line-height:1.6;}',
    '.email-content h1,.email-content h2,.email-content h3,.email-content h4,.email-content h5,.email-content h6{margin:0 0 16px;color:#0f172a;line-height:1.3;}',
    '.email-content ul,.email-content ol{margin:0 0 16px 24px;padding:0;}',
    '.email-content li{margin:0 0 8px;line-height:1.6;}',
    '.email-content pre{margin:0 0 16px;padding:16px;background:#0f172a;color:#e2e8f0;border-radius:12px;overflow:auto;}',
    '.email-content code{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,Liberation Mono,monospace;}',
    '.email-content table{width:100%;margin:0 0 16px;border-collapse:collapse;border:1px solid #cbd5e1;}',
    '.email-content th,.email-content td{padding:10px 12px;border:1px solid #cbd5e1;text-align:left;vertical-align:top;}',
    '.email-content th{background:#f1f5f9;font-weight:600;}',
    '.email-content img{max-width:100%;height:auto;border-radius:12px;}',
    '.email-content blockquote{margin:0 0 16px;padding-left:16px;border-left:4px solid #cbd5e1;color:#475569;}',
    '.email-content a{color:#2563eb;text-decoration:underline;}',
    '.email-content hr{border:none;border-top:1px solid #e2e8f0;margin:24px 0;}',
    '.email-footnote a{color:#1d4ed8 !important;}',
    '</style>',
    '</head>',
    '<body class="email-bg" style="margin:0;padding:0;background:#f5f7fb;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="email-bg" style="padding:24px 12px;">',
    '<tr>',
    '<td align="center">',
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:${DEFAULT_EMAIL_RENDER_MAX_WIDTH_PX}px;">`,
    '<tr>',
    '<td align="center" style="padding-bottom:16px;">',
    buildEmailHeaderBrandImage(agentLabel),
    '</td>',
    '</tr>',
    '<tr>',
    '<td>',
    cardRailOpen,
    responseCardOpen,
    '<tr>',
    '<td style="font-size:14px;line-height:20px;color:#0f172a;padding-top:4px;">',
    cardInnerOpen,
    responseHeaderHtml,
    '<div class="email-content">',
    body,
    '</div>',
    cardInnerClose,
    '</td>',
    '</tr>',
    actionCtaHtml,
    '</table>',
    cardRailClose,
    '</td>',
    '</tr>',
    '<tr>',
    '<td style="height:12px;font-size:0;line-height:0;">&nbsp;</td>',
    '</tr>',
    '<tr>',
    '<td>',
    cardRailOpen,
    infoCardOpen,
    examplePhraseHtml,
    warningHtml,
    '</table>',
    cardRailClose,
    '</td>',
    '</tr>',
    '</table>',
    '</td>',
    '</tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('');
}
