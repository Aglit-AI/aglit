#!/usr/bin/env -S npx ts-node
/**
 * Meridian AI Desktop App Custom Tool
 *
 * Provides automation for the Meridian AI desktop app.
 * Actions:
 * - view: View the app UI and get clickable elements
 * - open: Open the Meridian AI app
 * - ask_meridian: Focus Meridian input and submit a message quickly (no reply wait)
 * - send_message: Type a message into the chat, send it, and return the AI's reply
 * - get_chat_history: Get the full chat history from the current session
 * - export_csv: Export the current sheet/data as CSV (with formulas)
 * - click: Click on a UI element
 * - type: Type text into the app
 *
 * The send_message action now waits for and returns the AI's response by default.
 * Use waitForReply: false to send without waiting, or replyTimeoutMs to adjust timeout.
 */
import os from 'node:os';
import path from 'node:path';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';

type MeridianAppAction =
  | 'view'
  | 'open'
  | 'ask_meridian'
  | 'send_message'
  | 'click'
  | 'type'
  | 'export_csv'
  | 'get_chat_history';

type MeridianAppInput = {
  action: MeridianAppAction;
  message?: string;
  elementLabel?: string;
  elementIndex?: number;
  x?: number;
  y?: number;
  text?: string;
  submit?: boolean;
  windowId?: string;
  waitMs?: number;
  waitForReply?: boolean; // Wait for AI reply after sending message
  replyTimeoutMs?: number; // Max time to wait for reply (default 30s)
  includeFormulas?: boolean; // Include formulas in CSV export
};

type ViewElement = {
  index: number;
  label: string;
  type?: string;
  bounds?: [number, number, number, number];
  center?: { x: number; y: number };
};

type ViewResult = {
  windowId?: string;
  elements: ViewElement[];
  chatInput?: ViewElement;
  sendButton?: ViewElement;
  indexPath?: string;
  indexUri?: string;
};

type ChatMessage = {
  role: 'user' | 'assistant';
  content: string;
  timestamp?: string;
};

type MeridianAppOutput = {
  success: boolean;
  action: string;
  appId: string;
  windowId?: string;
  elements?: ViewElement[];
  chatInput?: ViewElement;
  sendButton?: ViewElement;
  indexPath?: string;
  indexUri?: string;
  elementCount?: number;
  sentMessage?: string;
  aiReply?: string; // The AI's response to the sent message
  chatHistory?: ChatMessage[]; // Full chat history
  clickedElement?: ViewElement;
  typedText?: string;
  csvData?: string; // Exported CSV data
  csvPath?: string; // Path where CSV was saved
  error?: string;
};

// Bundle ID for Meridian AI desktop app
const APP_ID = 'com.meridian.desktop.staging';

const DEFAULT_WAIT_MS = 500;
const MAX_WAIT_MS = 10000;
const DEFAULT_DOWNLOADS_DIR = path.join(os.homedir(), 'Downloads');

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const normalizeInput = (raw: Record<string, unknown>): MeridianAppInput => {
  const action = (parseString(raw.action) || 'view') as MeridianAppAction;
  const allowed: MeridianAppAction[] = [
    'view',
    'open',
    'ask_meridian',
    'send_message',
    'click',
    'type',
    'export_csv',
    'get_chat_history',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  return {
    action,
    message: parseString(raw.message),
    elementLabel: parseString(raw.elementLabel),
    elementIndex: parseNumber(raw.elementIndex),
    x: parseNumber(raw.x),
    y: parseNumber(raw.y),
    text: parseString(raw.text),
    submit: parseBoolean(raw.submit),
    windowId: parseString(raw.windowId),
    waitMs: parseNumber(raw.waitMs),
    waitForReply: parseBoolean(raw.waitForReply) ?? true, // Default to waiting for reply
    replyTimeoutMs: parseNumber(raw.replyTimeoutMs) ?? 30000, // Default 30s timeout
    includeFormulas: parseBoolean(raw.includeFormulas) ?? true, // Default to including formulas
  };
};

/**
 * Open the Meridian AI app
 */
const openApp = async (input: MeridianAppInput): Promise<{ windowId?: string }> => {
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'open', appId: APP_ID },
    reason: 'Open Meridian AI app',
  });

  const result = unwrapToolResult(response) || {};

  if (input.waitMs) {
    await sleep(Math.min(input.waitMs, MAX_WAIT_MS));
  } else {
    await sleep(DEFAULT_WAIT_MS);
  }

  return { windowId: result.windowId };
};

/**
 * View the Meridian AI app and parse clickable elements
 */
const viewApp = async (input: MeridianAppInput): Promise<ViewResult> => {
  // First ensure app is open
  await runTool({
    toolName: 'p1_desktop',
    args: { action: 'open', appId: APP_ID },
    reason: 'Ensure Meridian AI app is open',
  });

  await sleep(DEFAULT_WAIT_MS);

  // Get the view with element detection
  const viewResponse = await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'view',
      appId: APP_ID,
      ...(input.windowId ? { windowId: input.windowId } : {}),
    },
    reason: 'View Meridian AI app UI',
  });

  const viewResult = unwrapToolResult(viewResponse) || {};
  const firstWindow =
    Array.isArray(viewResult.windows) && viewResult.windows.length > 0
      ? viewResult.windows[0]
      : null;

  const vision = firstWindow?.vision || {};
  const rawElements: Array<{
    b?: [number, number, number, number];
    t?: string;
    l?: string;
    k?: string;
  }> = vision.elements || vision.e || [];

  // Parse elements into a more usable format
  const elements: ViewElement[] = rawElements.map((el, idx) => {
    const bounds = el.b;
    const center = bounds
      ? { x: bounds[0] + bounds[2] / 2, y: bounds[1] + bounds[3] / 2 }
      : undefined;

    return {
      index: idx,
      label: el.l || el.t || `element-${idx}`,
      type: el.k,
      bounds,
      center,
    };
  });

  // Try to identify the chat input and send button
  let chatInput: ViewElement | undefined;
  let sendButton: ViewElement | undefined;

  for (const el of elements) {
    const label = el.label.toLowerCase();
    const type = (el.type || '').toLowerCase();

    // Look for chat input (usually a text field/area)
    if (
      (type.includes('textfield') ||
        type.includes('textarea') ||
        type.includes('input') ||
        type.includes('text')) &&
      (label.includes('message') ||
        label.includes('chat') ||
        label.includes('type') ||
        label.includes('ask') ||
        label.includes('prompt'))
    ) {
      chatInput = el;
    }

    // Look for send button
    if (
      (type.includes('button') || label.includes('send') || label.includes('submit')) &&
      el.bounds
    ) {
      if (
        !sendButton &&
        (label.includes('send') || label.includes('submit') || label.includes('>'))
      ) {
        sendButton = el;
      }
    }
  }

  // If we didn't find specific elements, try broader patterns
  if (!chatInput) {
    chatInput = elements.find(el => {
      const type = (el.type || '').toLowerCase();
      return type.includes('text') && el.bounds && el.bounds[3] < 150; // Short height = input field
    });
  }

  return {
    windowId: viewResult.windowId || firstWindow?.windowId,
    elements,
    chatInput,
    sendButton,
    indexPath: vision.indexPath,
    indexUri: vision.indexUri,
  };
};

/**
 * Extract chat messages from the app UI using accessibility/OCR
 */
const extractChatHistory = async (input: MeridianAppInput): Promise<ChatMessage[]> => {
  // Use p1_desktop with OCR to read the chat content
  const ocrResponse = await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'view',
      appId: APP_ID,
      include_ocr: true,
      ...(input.windowId ? { windowId: input.windowId } : {}),
    },
    reason: 'Extract chat text via OCR',
  });

  const ocrResult = unwrapToolResult(ocrResponse) || {};
  const firstWindow =
    Array.isArray(ocrResult.windows) && ocrResult.windows.length > 0 ? ocrResult.windows[0] : null;

  const ocrText = firstWindow?.vision?.ocr?.text || firstWindow?.ocr?.text || '';

  // Parse chat messages from OCR text
  // This is a heuristic approach - adjust patterns based on actual Meridian UI
  const messages: ChatMessage[] = [];

  // Look for message patterns - typically alternating user/assistant blocks
  // Common patterns: "You:", "Assistant:", timestamps, message bubbles
  const lines = ocrText.split('\n').filter((l: string) => l.trim());

  let currentRole: 'user' | 'assistant' = 'user';
  let currentContent: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();

    // Detect role changes based on common patterns
    if (/^(you|user|me):/i.test(trimmed)) {
      if (currentContent.length > 0) {
        messages.push({ role: currentRole, content: currentContent.join('\n').trim() });
        currentContent = [];
      }
      currentRole = 'user';
      currentContent.push(trimmed.replace(/^(you|user|me):\s*/i, ''));
    } else if (/^(assistant|ai|meridian|bot):/i.test(trimmed)) {
      if (currentContent.length > 0) {
        messages.push({ role: currentRole, content: currentContent.join('\n').trim() });
        currentContent = [];
      }
      currentRole = 'assistant';
      currentContent.push(trimmed.replace(/^(assistant|ai|meridian|bot):\s*/i, ''));
    } else if (trimmed) {
      currentContent.push(trimmed);
    }
  }

  // Add last message
  if (currentContent.length > 0) {
    messages.push({ role: currentRole, content: currentContent.join('\n').trim() });
  }

  return messages;
};

/**
 * Wait for AI to respond after sending a message
 */
const waitForAiReply = async (
  input: MeridianAppInput,
  messageCountBefore: number
): Promise<{ reply?: string; timedOut: boolean }> => {
  const timeout = input.replyTimeoutMs || 30000;
  const pollInterval = 1000; // Check every second
  const startTime = Date.now();

  while (Date.now() - startTime < timeout) {
    await sleep(pollInterval);

    // Check if there's a new message
    const history = await extractChatHistory(input);

    // Look for new assistant message
    if (history.length > messageCountBefore) {
      const lastMessage = history[history.length - 1];
      if (lastMessage.role === 'assistant') {
        return { reply: lastMessage.content, timedOut: false };
      }
    }

    // Also check for "typing" or "loading" indicators disappearing
    // by looking at element changes in the UI
  }

  return { timedOut: true };
};

/**
 * Send a message in the Meridian AI chat and optionally wait for reply
 */
const sendMessage = async (
  input: MeridianAppInput
): Promise<{ sent: boolean; message?: string; aiReply?: string; error?: string }> => {
  if (!input.message) {
    return { sent: false, error: 'message is required for send_message action' };
  }

  // Get initial chat history count to detect new messages
  const historyBefore = input.waitForReply ? await extractChatHistory(input) : [];
  const messageCountBefore = historyBefore.length;

  // Get the current view to find the chat input
  const view = await viewApp(input);

  // Click on the chat input if found
  if (view.chatInput?.center) {
    await runTool({
      toolName: 'p1_desktop',
      args: {
        action: 'click',
        x: view.chatInput.center.x,
        y: view.chatInput.center.y,
        appId: APP_ID,
      },
      reason: 'Click on chat input',
    });
    await sleep(300);
  }

  // Type the message
  await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'type',
      text: input.message,
      appId: APP_ID,
    },
    reason: `Type message: ${input.message.slice(0, 50)}${input.message.length > 50 ? '...' : ''}`,
  });

  await sleep(300);

  // Try to click the send button or press Enter
  if (view.sendButton?.center) {
    await runTool({
      toolName: 'p1_desktop',
      args: {
        action: 'click',
        x: view.sendButton.center.x,
        y: view.sendButton.center.y,
        appId: APP_ID,
      },
      reason: 'Click send button',
    });
  } else {
    // Fall back to pressing Enter
    await runTool({
      toolName: 'p1_desktop',
      args: {
        action: 'type',
        text: '',
        appId: APP_ID,
        submit_command: true,
      },
      reason: 'Press Enter to send message',
    });
  }

  // Wait for AI reply if requested
  if (input.waitForReply !== false) {
    const replyResult = await waitForAiReply(input, messageCountBefore);
    if (replyResult.reply) {
      return { sent: true, message: input.message, aiReply: replyResult.reply };
    }
    if (replyResult.timedOut) {
      return { sent: true, message: input.message, error: 'Timed out waiting for AI reply' };
    }
  }

  if (input.waitMs) {
    await sleep(Math.min(input.waitMs, MAX_WAIT_MS));
  } else {
    await sleep(DEFAULT_WAIT_MS);
  }

  return { sent: true, message: input.message };
};

/**
 * Ask Meridian quickly: target the input and submit without waiting for a reply.
 */
const askMeridian = async (
  input: MeridianAppInput
): Promise<{ sent: boolean; message?: string; error?: string }> => {
  if (!input.message) {
    return { sent: false, error: 'message is required for ask_meridian action' };
  }

  const sendResult = await sendMessage({
    ...input,
    waitForReply: false,
  });

  return {
    sent: sendResult.sent,
    message: sendResult.message,
    error: sendResult.error,
  };
};

/**
 * Export the current sheet/data as CSV
 * Uses keyboard shortcuts or menu navigation to trigger export
 */
const exportCsv = async (
  input: MeridianAppInput
): Promise<{ csvData?: string; csvPath?: string; error?: string }> => {
  // Ensure app is open and focused
  await runTool({
    toolName: 'p1_desktop',
    args: { action: 'open', appId: APP_ID },
    reason: 'Ensure Meridian AI app is open for export',
  });
  await sleep(DEFAULT_WAIT_MS);

  // Try keyboard shortcut for export (Cmd+Shift+E is common)
  // Or navigate via menu: File > Export > CSV
  await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'keyboard',
      key: 'e',
      modifiers: ['command', 'shift'],
      appId: APP_ID,
    },
    reason: 'Trigger export via keyboard shortcut',
  });
  await sleep(1000);

  // Check if an export dialog appeared by looking for save dialog elements
  const viewResponse = await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'view',
      appId: APP_ID,
      include_ocr: true,
    },
    reason: 'Check for export dialog',
  });

  const viewResult = unwrapToolResult(viewResponse) || {};
  const firstWindow =
    Array.isArray(viewResult.windows) && viewResult.windows.length > 0
      ? viewResult.windows[0]
      : null;

  // Look for CSV option or file save dialog
  const elements = firstWindow?.vision?.elements || [];
  const csvOption = elements.find((el: any) => {
    const label = (el.l || el.t || '').toLowerCase();
    return label.includes('csv') || label.includes('export') || label.includes('save');
  });

  if (csvOption) {
    // Click the CSV option if found
    const bounds = csvOption.b;
    if (bounds) {
      await runTool({
        toolName: 'p1_desktop',
        args: {
          action: 'click',
          x: bounds[0] + bounds[2] / 2,
          y: bounds[1] + bounds[3] / 2,
          appId: APP_ID,
        },
        reason: 'Click CSV export option',
      });
      await sleep(500);
    }
  }

  // If formulas should be included, look for that option
  if (input.includeFormulas) {
    const formulaOption = elements.find((el: any) => {
      const label = (el.l || el.t || '').toLowerCase();
      return label.includes('formula') || label.includes('include formula');
    });

    if (formulaOption?.b) {
      await runTool({
        toolName: 'p1_desktop',
        args: {
          action: 'click',
          x: formulaOption.b[0] + formulaOption.b[2] / 2,
          y: formulaOption.b[1] + formulaOption.b[3] / 2,
          appId: APP_ID,
        },
        reason: 'Enable include formulas option',
      });
      await sleep(300);
    }
  }

  // Press Enter to confirm export
  await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'type',
      text: '',
      appId: APP_ID,
      submit_command: true,
    },
    reason: 'Confirm export',
  });
  await sleep(1000);

  // Try to read the exported file from clipboard or recent downloads
  // For now, indicate the export was triggered
  return {
    csvPath: path.join(DEFAULT_DOWNLOADS_DIR, 'meridian_export.csv'),
    error: 'Export triggered - check Downloads folder for the CSV file',
  };
};

/**
 * Get full chat history
 */
const getChatHistory = async (
  input: MeridianAppInput
): Promise<{ history: ChatMessage[]; error?: string }> => {
  const history = await extractChatHistory(input);
  return { history };
};

/**
 * Click on an element
 */
const clickElement = async (
  input: MeridianAppInput
): Promise<{ clicked?: ViewElement; error?: string }> => {
  // If coordinates provided, use them directly
  if (input.x !== undefined && input.y !== undefined) {
    await runTool({
      toolName: 'p1_desktop',
      args: {
        action: 'click',
        x: input.x,
        y: input.y,
        appId: APP_ID,
      },
      reason: `Click at (${input.x}, ${input.y})`,
    });

    return { clicked: { index: -1, label: `(${input.x}, ${input.y})` } };
  }

  // Get view to find element
  const view = await viewApp(input);

  let targetElement: ViewElement | undefined;

  if (input.elementIndex !== undefined) {
    targetElement = view.elements[input.elementIndex];
  } else if (input.elementLabel) {
    const searchLabel = input.elementLabel.toLowerCase();
    targetElement = view.elements.find(
      el => el.label.toLowerCase() === searchLabel || el.label.toLowerCase().includes(searchLabel)
    );
  }

  if (!targetElement) {
    return { error: 'Element not found. Use view action to see available elements.' };
  }

  if (!targetElement.center) {
    return { error: 'Element has no clickable coordinates' };
  }

  await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'click',
      x: targetElement.center.x,
      y: targetElement.center.y,
      appId: APP_ID,
    },
    reason: `Click on element: ${targetElement.label}`,
  });

  if (input.waitMs) {
    await sleep(Math.min(input.waitMs, MAX_WAIT_MS));
  }

  return { clicked: targetElement };
};

/**
 * Type text into the app
 */
const typeText = async (input: MeridianAppInput): Promise<{ typed?: string; error?: string }> => {
  if (!input.text) {
    return { error: 'text is required for type action' };
  }

  await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'type',
      text: input.text,
      appId: APP_ID,
      ...(input.submit ? { submit_command: true } : {}),
    },
    reason: `Type text: ${input.text.slice(0, 30)}${input.text.length > 30 ? '...' : ''}`,
  });

  if (input.waitMs) {
    await sleep(Math.min(input.waitMs, MAX_WAIT_MS));
  }

  return { typed: input.text };
};

const outputJson = (payload: MeridianAppOutput) => {
  console.log(JSON.stringify(payload, null, 2));
};

/**
 * Main entry point
 */
async function main(): Promise<void> {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let output: MeridianAppOutput = {
    success: false,
    action: input.action,
    appId: APP_ID,
  };

  try {
    switch (input.action) {
      case 'open': {
        const openResult = await openApp(input);
        output = {
          ...output,
          success: true,
          windowId: openResult.windowId,
        };
        break;
      }

      case 'view': {
        const viewResult = await viewApp(input);
        output = {
          ...output,
          success: true,
          windowId: viewResult.windowId,
          elements: viewResult.elements.slice(0, 50), // Limit output size
          chatInput: viewResult.chatInput,
          sendButton: viewResult.sendButton,
          indexPath: viewResult.indexPath,
          indexUri: viewResult.indexUri,
          elementCount: viewResult.elements.length,
        };
        break;
      }

      case 'send_message': {
        const sendResult = await sendMessage(input);
        output = {
          ...output,
          success: sendResult.sent,
          sentMessage: sendResult.message,
          aiReply: sendResult.aiReply,
          error: sendResult.error,
        };
        break;
      }

      case 'ask_meridian': {
        const askResult = await askMeridian(input);
        output = {
          ...output,
          success: askResult.sent,
          sentMessage: askResult.message,
          error: askResult.error,
        };
        break;
      }

      case 'get_chat_history': {
        const historyResult = await getChatHistory(input);
        output = {
          ...output,
          success: true,
          chatHistory: historyResult.history,
          error: historyResult.error,
        };
        break;
      }

      case 'export_csv': {
        const exportResult = await exportCsv(input);
        output = {
          ...output,
          success: !!exportResult.csvPath && !exportResult.error?.includes('failed'),
          csvData: exportResult.csvData,
          csvPath: exportResult.csvPath,
          error: exportResult.error,
        };
        break;
      }

      case 'click': {
        const clickResult = await clickElement(input);
        output = {
          ...output,
          success: !clickResult.error,
          clickedElement: clickResult.clicked,
          error: clickResult.error,
        };
        break;
      }

      case 'type': {
        const typeResult = await typeText(input);
        output = {
          ...output,
          success: !typeResult.error,
          typedText: typeResult.typed,
          error: typeResult.error,
        };
        break;
      }

      default:
        output.error = `Unknown action: ${input.action}`;
    }
  } catch (error) {
    output.success = false;
    output.error = error instanceof Error ? error.message : String(error);
  }

  outputJson(output);
  process.exit(output.success ? 0 : 1);
}

main().catch(error => {
  console.log(
    JSON.stringify(
      {
        success: false,
        action: 'unknown',
        appId: APP_ID,
        error: error instanceof Error ? error.message : String(error),
      },
      null,
      2
    )
  );
  process.exit(1);
});
