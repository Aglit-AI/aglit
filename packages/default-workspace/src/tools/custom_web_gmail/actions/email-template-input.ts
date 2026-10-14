import {
  EMAIL_TEMPLATE_MAX_BYTES,
  type EmailTemplateSubstitutions,
  substituteEmailTemplate,
} from '../shared/email-presentation/email-template-substitutions.js';
import {
  markdownToAglitEmailText,
  renderMarkdownBlocks,
} from '../shared/email-presentation/task-email-template.js';

type Format = 'html' | 'markdown' | 'text';
type FileRead = {
  success?: boolean;
  content?: string;
  continuation?: { hasMore?: boolean; isPartial?: boolean };
};
type Reader = (path: string) => Promise<FileRead>;

export async function readNativeEmailTemplateFile(
  filePath: string,
  runtime: {
    runTool: (request: {
      toolName: string;
      args: Record<string, unknown>;
      reason: string;
      timeoutMs: number;
    }) => Promise<unknown>;
    unwrapToolResult: (response: unknown) => FileRead | null;
  }
): Promise<FileRead> {
  const read = await runtime.runTool({
    toolName: 'p1_file',
    args: { action: 'view', file_path: filePath, max_lines: 2000, x_aglit_ai_risk_score: 15 },
    reason: 'Read email template',
    timeoutMs: 30_000,
  });
  const result = runtime.unwrapToolResult(read) as {
    action?: unknown;
    filePath?: unknown;
    isError?: unknown;
    success?: boolean;
    continuation?: FileRead['continuation'];
    content?: unknown;
  } | null;
  if (!result || result.success === false || result.isError === true) return { success: false };
  if (result.action !== 'file_view' || result.isError !== false || result.filePath !== filePath.trim()) {
    return { success: false };
  }
  if (result.success === true && typeof result.content === 'string') return { success: true, content: result.content, continuation: result.continuation };
  // The shared runtime preserves the MCP envelope. A successful audited text
  // file view contains one text block; never interpret an error or image proof
  // as an email template, or discard its pagination receipt.
  if (result.action !== 'file_view' || result.isError !== false || !Array.isArray(result.content)) {
    return { success: false };
  }
  const blocks = result.content as Array<{ type?: unknown; text?: unknown }>;
  if (blocks.length !== 1 || blocks[0]?.type !== 'text' || typeof blocks[0].text !== 'string') {
    return { success: false };
  }
  return { success: true, content: blocks[0].text, continuation: result.continuation };
}

function validate(input: Record<string, unknown>) {
  const t = input.email_template as Record<string, unknown>;
  if (
    input.action !== 'send_email' ||
    ['body', 'bodyText', 'bodyHtml', 'bodyRuns'].some(key => input[key] !== undefined)
  )
    throw new Error('email_template requires send_email and cannot be combined with body inputs.');
  if (!t || typeof t !== 'object' || Array.isArray(t))
    throw new Error('email_template must be an object.');
  const allowed = new Set(['file_path', 'template', 'format', 'substitutions']);
  if (Object.keys(t).some(key => !allowed.has(key)))
    throw new Error(
      'File and string email templates accept only file_path, template, format and substitutions.'
    );
  if ((t.file_path !== undefined) === (t.template !== undefined))
    throw new Error('Select exactly one email template file_path or template string.');
  if (t.template !== undefined && (typeof t.template !== 'string' || !t.template.trim()))
    throw new Error('Email template string must be nonempty.');
  if (
    t.file_path !== undefined &&
    (typeof t.file_path !== 'string' ||
      !/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(t.file_path) ||
      t.file_path.includes('\0'))
  )
    throw new Error('Email template file_path must be an absolute owning-device path.');
  const extension =
    typeof t.file_path === 'string' ? t.file_path.split('.').at(-1)?.toLowerCase() : undefined;
  const format =
    t.format === undefined
      ? t.template !== undefined || extension === 'html' || extension === 'htm'
        ? 'html'
        : extension === 'md'
          ? 'markdown'
          : extension === 'txt'
            ? 'text'
            : undefined
      : t.format;
  if (!['html', 'markdown', 'text'].includes(format as string))
    throw new Error(
      'Email template format must be html, markdown or text; specify it for other file extensions.'
    );
  const substitutions = (
    t.substitutions === undefined ? {} : t.substitutions
  ) as EmailTemplateSubstitutions;
  substituteEmailTemplate('validate substitutions', substitutions);
  return { t, format: format as Format, substitutions };
}

function bodies(template: string, format: Format, substitutions: EmailTemplateSubstitutions) {
  const rendered = substituteEmailTemplate(template, substitutions, format === 'html');
  if (format === 'html')
    return {
      html: rendered,
      text: rendered
        .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/<a\b[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .trim(),
    };
  if (format === 'markdown')
    return { html: renderMarkdownBlocks(rendered), text: markdownToAglitEmailText(rendered) };
  return {
    html:
      '<div style="white-space:pre-wrap">' +
      rendered
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;') +
      '</div>',
    text: rendered,
  };
}

export function buildStringEmailTemplate(input: Record<string, unknown>) {
  const { t, format, substitutions } = validate(input);
  if (t.file_path !== undefined)
    throw new Error('Email template file requires the audited file reader.');
  return bodies(t.template as string, format, substitutions);
}

export async function resolveFileEmailTemplate(input: Record<string, unknown>, reader: Reader) {
  const { t, format, substitutions } = validate(input);
  if (t.file_path === undefined) throw new Error('Email template file_path is required.');
  const file = await reader(t.file_path as string);
  if (
    file.success !== true ||
    typeof file.content !== 'string' ||
    file.continuation?.hasMore ||
    file.continuation?.isPartial
  )
    throw new Error('Email template file read failed or was incomplete.');
  if (new TextEncoder().encode(file.content).length > EMAIL_TEMPLATE_MAX_BYTES)
    throw new Error('Email template file exceeds 256 KiB.');
  return bodies(file.content, format, substitutions);
}
