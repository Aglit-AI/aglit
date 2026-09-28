import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_ID = 'custom_web_chatgpt';
const SESSION_ID = `chatgpt-simple-e2e-${Date.now().toString(36)}`;
const TOOL_WAIT_SECONDS = 300;
const TOOL_WAIT_TIMEOUT_MS = 360_000;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const stripExecutionIdSuffix = (text: string): string =>
  text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');

const extractOutputFilePathFromCandidate = (candidate: any): string | undefined => {
  if (!candidate) return undefined;
  if (typeof candidate === 'string') {
    const parsed = toNonEmptyString(candidate);
    return parsed || undefined;
  }
  if (typeof candidate === 'object') {
    const absolutePath = toNonEmptyString((candidate as any).absolutePath);
    if (absolutePath) return absolutePath;
    const sessionPath = toNonEmptyString((candidate as any).sessionPath);
    if (sessionPath) {
      return path.join(
        process.env.AGLIT_USER_DATA_PATH ||
          path.join(process.env.HOME || '', 'Library', 'Application Support', 'Aglit AI (Dev)'),
        sessionPath
      );
    }
  }
  return undefined;
};

const extractOutputFilePath = (rawResult: any): string | undefined => {
  const candidates = [
    rawResult?._meta?.outputFile,
    rawResult?._meta?.result?.outputFile,
    rawResult?.outputFile,
    rawResult?.structured_content?.outputFile,
  ];

  for (const candidate of candidates) {
    const resolved = extractOutputFilePathFromCandidate(candidate);
    if (resolved) return resolved;
  }

  return undefined;
};

const parseOutputFileResult = (outputFilePath: string): any => {
  if (!fs.existsSync(outputFilePath)) return undefined;
  const raw = fs.readFileSync(outputFilePath, 'utf-8');
  const parsed = JSON.parse(raw);
  if (parsed && typeof parsed === 'object' && parsed.result && typeof parsed.result === 'object') {
    return parsed.result;
  }
  return parsed;
};

const parseResult = (value: { rawResult?: any; response: string }): any => {
  const rawText =
    value.rawResult?.content?.find?.((entry: any) => entry?.type === 'text')?.text ||
    value.response;
  const cleaned = stripExecutionIdSuffix(String(rawText || '')).trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.result &&
      typeof parsed.result === 'object'
    ) {
      return parsed.result;
    }
    if (typeof parsed === 'string') {
      try {
        return JSON.parse(stripExecutionIdSuffix(parsed));
      } catch {
        return { response: parsed };
      }
    }
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.message === 'string' &&
      /Result omitted from inline tool output/i.test(parsed.message)
    ) {
      const outputFilePath =
        extractOutputFilePathFromCandidate((parsed as any).outputFile) ||
        extractOutputFilePath(value.rawResult);
      if (outputFilePath) {
        const outputFileParsed = parseOutputFileResult(outputFilePath);
        if (outputFileParsed !== undefined) {
          return outputFileParsed;
        }
      }
    }
    return parsed;
  } catch {
    return { response: cleaned };
  }
};

const parseResultText = (text: string): any => {
  const cleaned = stripExecutionIdSuffix(String(text || '')).trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.result &&
      typeof parsed.result === 'object'
    ) {
      return parsed.result;
    }
    if (typeof parsed === 'string') {
      try {
        return JSON.parse(stripExecutionIdSuffix(parsed));
      } catch {
        return { response: parsed };
      }
    }
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as any).message === 'string' &&
      /Result omitted from inline tool output/i.test((parsed as any).message)
    ) {
      const outputFilePath = extractOutputFilePathFromCandidate((parsed as any).outputFile);
      if (outputFilePath) {
        const outputFileParsed = parseOutputFileResult(outputFilePath);
        if (outputFileParsed !== undefined) {
          return outputFileParsed;
        }
      }
    }
    return parsed;
  } catch {
    return { response: cleaned };
  }
};

const extractToolExecutionId = (text: string): string | undefined => {
  const direct = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  if (direct?.[1]) return direct[1];
  const inline = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
  return inline?.[1];
};

const extractToolUseFilePath = (waitResult: {
  rawResult?: any;
  response?: string;
}): string | undefined => {
  const metaPath = waitResult.rawResult?._meta?.result?.toolUseFilePath;
  if (typeof metaPath === 'string' && metaPath.trim()) return metaPath.trim();
  const responseText = typeof waitResult.response === 'string' ? waitResult.response : '';
  const match = responseText.match(/toolUseFile:\s*(.+)/i);
  return match?.[1]?.trim();
};

async function waitForDeferredToolResult(agentId: string, toolExecutionId: string): Promise<any> {
  const waitResult = await harness.executeTool(
    'p1_system',
    {
      action: 'wait',
      seconds: TOOL_WAIT_SECONDS,
      tool_execution_id: toolExecutionId,
      poll_interval_ms: 1000,
    } as any,
    agentId,
    {
      timeout: TOOL_WAIT_TIMEOUT_MS,
      sessionId: SESSION_ID,
      reason: `Wait for deferred custom tool execution ${toolExecutionId}`,
    }
  );
  if (!waitResult.success) {
    throw new Error(
      waitResult.error || waitResult.response || `wait failed for ${toolExecutionId}`
    );
  }

  const toolUseFilePath = extractToolUseFilePath(waitResult);
  if (!toolUseFilePath || !fs.existsSync(toolUseFilePath)) {
    throw new Error(`Unable to find deferred tool output file for ${toolExecutionId}`);
  }
  const rawFile = fs.readFileSync(toolUseFilePath, 'utf-8');
  const record = JSON.parse(rawFile) as any;
  const deferredText = record?.response?.content?.find?.(
    (entry: any) => entry?.type === 'text'
  )?.text;
  if (typeof deferredText !== 'string') {
    throw new Error(`Deferred tool output missing text for ${toolExecutionId}`);
  }
  return parseResultText(deferredText);
}

async function invoke(agentId: string, payload: Record<string, unknown>): Promise<any> {
  console.log(`➡️ ${TOOL_ID}.${String(payload.action)}`);
  const result = await harness.executeTool(
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: TOOL_ID,
      payload,
    } as any,
    agentId,
    {
      timeout: null,
      sessionId: SESSION_ID,
    }
  );
  if (!result.success) {
    const deferredExecutionId = extractToolExecutionId(String(result.error || ''));
    if (deferredExecutionId) {
      return await waitForDeferredToolResult(agentId, deferredExecutionId);
    }
    throw new Error(result.error || `invoke failed: ${JSON.stringify(payload)}`);
  }
  const parsed = parseResult(result);
  const deferredExecutionId = extractToolExecutionId(String(parsed?.response || ''));
  if (deferredExecutionId) {
    return await waitForDeferredToolResult(agentId, deferredExecutionId);
  }
  return parsed;
}

const trackTab = (tabIds: Set<string>, value: any): void => {
  if (value && typeof value.tabId === 'string' && value.tabId.trim()) {
    tabIds.add(value.tabId.trim());
  }
};

async function closeTrackedTabs(agentId: string, tabIds: Set<string>): Promise<void> {
  for (const tabId of tabIds) {
    try {
      await harness.executeTool(
        'p1_browser',
        {
          action: 'close_tab',
          tabId,
        } as any,
        agentId,
        {
          timeout: 20_000,
          sessionId: SESSION_ID,
        }
      );
    } catch {
      // best-effort cleanup
    }
  }
}

function assertIds(value: any, label: string): void {
  if (!value || typeof value !== 'object') {
    throw new Error(`${label} missing output object`);
  }
  if (typeof value.appId !== 'string' || value.appId.length === 0) {
    throw new Error(`${label} missing appId: ${JSON.stringify(value)}`);
  }
  if (typeof value.tabId !== 'string') {
    throw new Error(`${label} missing tabId: ${JSON.stringify(value)}`);
  }
}

async function main(): Promise<void> {
  console.log('🧪 custom_web_chatgpt simplified E2E');
  const available = await harness.ensureServerAvailable({
    attempts: 8,
    delayMs: 1000,
    timeoutMs: 4000,
  });
  if (!available) {
    throw new Error('Server not available. Start with pnpm run dev');
  }

  const agent = await harness.createTestAgent({
    name: 'ChatGPT Simplified E2E',
    toolIds: ['p1_custom', 'p1_browser', 'p1_system', TOOL_ID],
  });
  const tabIds = new Set<string>();

  try {
    const login = await invoke(agent.id, {
      action: 'login_with_google',
    });
    trackTab(tabIds, login);
    assertIds(login, 'login_with_google');
    if (typeof login.response !== 'string') {
      throw new Error(`login_with_google missing response: ${JSON.stringify(login)}`);
    }

    const send = await invoke(agent.id, {
      action: 'send_message',
      prompt: 'Reply with: hello from custom_web_chatgpt',
      ...(login.tabId ? { tabId: login.tabId } : {}),
    });
    trackTab(tabIds, send);

    if (send.error) {
      throw new Error(`send_message returned error: ${JSON.stringify(send)}`);
    }
    if (typeof send.response !== 'string') {
      throw new Error(`send_message missing response: ${JSON.stringify(send)}`);
    }
    if (!Array.isArray(send.attachments)) {
      throw new Error(`send_message missing attachments array: ${JSON.stringify(send)}`);
    }
    assertIds(send, 'send_message');

    const imagePath = path.resolve(__dirname, '../custom_web_gemini/test_blue_square.png');
    if (!fs.existsSync(imagePath)) {
      throw new Error(`Missing image fixture for edit test: ${imagePath}`);
    }

    const edit = await invoke(agent.id, {
      action: 'send_message',
      prompt:
        'Edit this image into a clean icon: transparent background, smooth edges, bright cyan fill, and return the edited image.',
      fileAssetPaths: [imagePath],
      ...(send.tabId || login.tabId ? { tabId: send.tabId || login.tabId } : {}),
    });
    trackTab(tabIds, edit);

    if (edit.error) {
      throw new Error(`image edit returned error: ${JSON.stringify(edit)}`);
    }
    if (typeof edit.response !== 'string' || edit.response.length === 0) {
      throw new Error(`image edit missing response: ${JSON.stringify(edit)}`);
    }
    if (!Array.isArray(edit.attachments) || edit.attachments.length === 0) {
      throw new Error(`image edit missing downloaded attachments: ${JSON.stringify(edit)}`);
    }
    const expectedSessionFragment = path.normalize(
      path.join('agents', agent.id, 'sessions', SESSION_ID)
    );
    for (const attachmentPath of edit.attachments) {
      if (typeof attachmentPath !== 'string' || !attachmentPath.trim()) {
        throw new Error(`image edit attachment path invalid: ${JSON.stringify(edit.attachments)}`);
      }
      if (!fs.existsSync(attachmentPath)) {
        throw new Error(`downloaded attachment does not exist: ${attachmentPath}`);
      }
      const normalizedAttachmentPath = path.normalize(attachmentPath);
      if (!normalizedAttachmentPath.includes(expectedSessionFragment)) {
        throw new Error(
          `downloaded attachment is outside session folder: ${attachmentPath} (expected segment: ${expectedSessionFragment})`
        );
      }
    }
    assertIds(edit, 'send_message(image_edit)');

    console.log('✅ login_with_google/send_message contract works with edited image download');
  } finally {
    await closeTrackedTabs(agent.id, tabIds);
    await harness.cleanup();
  }
}

main().catch(async error => {
  console.error('❌ E2E failed:', error);
  await harness.cleanup();
  process.exit(1);
});
