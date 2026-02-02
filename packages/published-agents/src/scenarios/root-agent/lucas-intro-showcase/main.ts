#!/usr/bin/env -S npx ts-node
import os from 'node:os';
import path from 'node:path';
import { executeTool as execTool } from '@aglit-ai/sdk';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Prefer explicit port overrides; default to dev 49217 and fall back to prod 49117.
const serverPort =
  process.env.SERVER_PORT ||
  process.env.PORT ||
  process.env.AGLIT_SERVER_PORT ||
  process.env.AGLIT_DESKTOP_SERVER_PORT ||
  '49217';
// Prefer IPv6 loopback (matches dev app binding), fallback is overrideable via env.
const baseHost = process.env.AGLIT_HOST || '[::1]';
const candidateBaseUrls = [
  process.env.AGLIT_DESKTOP_BASE_URL,
  process.env.AGLIT_BASE_URL,
  process.env.AGLIT_API_URL,
  `http://${baseHost}:${serverPort}`,
  serverPort !== '49117' ? `http://${baseHost}:49117` : null,
].filter((value): value is string => !!value && typeof value === 'string');
const agentId = process.env.AGENT_ID || 'root-agent';
const apiKey =
  process.env.PUBLIC_CHAT_API_KEY ||
  process.env.AGLIT_CHAT_API_KEY ||
  process.env.AGLIT_API_KEY ||
  '';

const parsedContext = (() => {
  try {
    return process.env.CONTEXT ? JSON.parse(process.env.CONTEXT) : {};
  } catch (error) {
    console.warn('Failed to parse CONTEXT env, using empty object', error);
    return {};
  }
})();

const scenarioSessionId = (() => {
  try {
    const fromEnv = process.env.SESSION_ID || process.env.SESSION;
    if (fromEnv && fromEnv.trim()) return fromEnv.trim();
    if (
      typeof process.env.CONTEXT_SESSION_ID === 'string' &&
      process.env.CONTEXT_SESSION_ID.trim()
    ) {
      return process.env.CONTEXT_SESSION_ID.trim();
    }
    const fromContext =
      parsedContext && typeof parsedContext.sessionId === 'string' ? parsedContext.sessionId : null;
    if (fromContext && fromContext.trim()) {
      return fromContext.trim();
    }
  } catch {
    // ignore
  }
  return 'scenario-lucas-intro';
})();

const newsUrl = process.env.NEWS_URL || parsedContext.newsUrl || 'https://news.yahoo.com';
const checkerboardSize = (() => {
  const raw = process.env.CHECKERBOARD_SIZE || parsedContext.checkerboardSize;
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  if (Number.isFinite(parsed) && parsed >= 4 && parsed <= 20) {
    return parsed;
  }
  return 8;
})();
const introLine =
  process.env.INTRO_LINE ||
  parsedContext.introLine ||
  "Hey there, I'm Lucas. Let me show you how I can automate shell work, browse news, and shape data.";

async function runTool(name: string, args: Record<string, unknown>, reason: string): Promise<any> {
  const requestId = `scenario-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
  const request: any = {
    jsonrpc: '2.0',
    id: requestId,
    params: {
      name,
      arguments: {
        reason,
        ...args,
        x_aglit_ai_tool_reason: reason,
      },
    },
    context: { agentId, sessionId: scenarioSessionId, userHidden: false },
    _meta: {
      sessionId: scenarioSessionId,
      conversationSessionId: scenarioSessionId,
      stream: false,
      source: 'scenario',
      hiddenFromConversation: false,
    },
  };

  let lastError: any;
  for (const baseUrl of candidateBaseUrls) {
    try {
      return await execTool({
        baseUrl,
        agentId,
        headers: apiKey ? { 'x-api-key': apiKey } : undefined,
        request,
      });
    } catch (error) {
      lastError = error;
      console.warn(
        `Failed to run tool ${name} via ${baseUrl}:`,
        (error as Error)?.message || error
      );
    }
  }

  throw lastError || new Error(`No baseUrl succeeded for tool ${name}`);
}

function extractWindowId(result: any): string | undefined {
  const root = result?.data || result;
  const resultBlock = (root as any)?.result || (root as any)?.results || (root as any)?.content;
  return resultBlock?.windowId || resultBlock?.browserId || resultBlock?.id;
}

function normalizeHeadlines(raw: any): Array<{ title: string; url: string }> {
  if (!raw) return [];
  const items: Array<{ title: string; url: string }> = Array.isArray(raw)
    ? raw
    : Array.isArray(raw.headlines)
      ? raw.headlines
      : [];
  const seen = new Set<string>();
  const normalized: Array<{ title: string; url: string }> = [];
  items.forEach(entry => {
    const title = String((entry as any)?.title || '').trim();
    const url = String((entry as any)?.url || '').trim();
    if (!title || !url) return;
    const key = `${title}::${url}`;
    if (seen.has(key)) return;
    seen.add(key);
    const absoluteUrl = (() => {
      try {
        return new URL(url, newsUrl).toString();
      } catch {
        return url;
      }
    })();
    normalized.push({ title, url: absoluteUrl });
  });
  return normalized.slice(0, 5);
}

async function speak(text: string, reason: string): Promise<void> {
  await runTool(
    'p1_avatar',
    {
      action: 'speak',
      text,
      use_cached: true,
    },
    reason
  );
}

async function narrateAndPause(text: string, reason: string, pauseMs = 750) {
  await speak(text, reason);
  await sleep(pauseMs);
}

async function openTerminalAndHello(): Promise<string | undefined> {
  const open = await runTool(
    'p1_terminal',
    { action: 'open' },
    'Opening a terminal to demo shell control'
  );
  const terminalId =
    extractWindowId(open) || (open?.data as any)?.windowId || (open as any)?.windowId;

  if (terminalId) {
    await runTool(
      'p1_terminal',
      { action: 'type', windowId: terminalId, text: 'echo "hello world"', submit_command: true },
      'Typing a hello-world command'
    );
  }

  return terminalId;
}

async function fetchYahooHeadlines(): Promise<{ browserId?: string; headlines: string[] }> {
  const nav = await runTool(
    'p1_browser',
    { action: 'navigate', url: newsUrl, browserType: 'chrome' },
    'Opening Yahoo News to pull top headlines'
  );
  const browserId = extractWindowId(nav);
  await sleep(2500);

  const js = `
    (() => {
      const seen = new Set();
      const results = [];
      const pushItem = (title, url) => {
        const cleanTitle = (title || '').trim();
        const cleanUrl = (url || '').trim();
        if (!cleanTitle || !cleanUrl) return;
        const key = cleanTitle.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        results.push({ title: cleanTitle, url: cleanUrl });
      };

      document.querySelectorAll('h1 a, h2 a, h3 a, article a, a[href*="news.yahoo.com"]').forEach(a => {
        pushItem(a.textContent, a.href || a.getAttribute('href'));
      });

      // Fallback: look for <h1>/<h2> without anchors
      if (results.length < 5) {
        document.querySelectorAll('h1, h2, h3').forEach(h => {
          const text = (h.textContent || '').trim();
          const link = h.querySelector('a');
          pushItem(text, link?.href || link?.getAttribute('href') || window.location.href);
        });
      }

      return { headlines: results.slice(0, 5) };
    })();
  `;

  let headlines: Array<{ title: string; url: string }> = [];
  try {
    const exec = await runTool(
      'p1_browser',
      { action: 'execute_javascript', windowId: browserId, code: js, timeout: 15000 },
      'Collecting the top Yahoo News headlines'
    );
    const raw = (exec?.data as any)?.result ?? (exec as any)?.result ?? exec;
    headlines = normalizeHeadlines(raw);
  } catch (error) {
    console.warn('Failed to collect Yahoo headlines:', (error as Error)?.message || error);
  }

  return { browserId, headlines: headlines.map(h => `${h.title} — ${h.url}`) };
}

async function createCheckerboardSheet(
  preferredTerminalId?: string
): Promise<{ path?: string; terminalId?: string }> {
  await narrateAndPause(
    'Finally, I will generate a checkerboard CSV with a pawn move and open it in Numbers.',
    'Narrating the Numbers checkerboard step'
  );
  const terminalId =
    preferredTerminalId ||
    extractWindowId(
      await runTool('p1_terminal', { action: 'open' }, 'Opening a terminal for spreadsheet demo')
    );

  const csvPath = path.join(os.tmpdir(), 'lucas_checkerboard.csv');
  const csvPathForPython = csvPath.replace(/\\/g, '\\\\');
  const pythonScript = `python3 - <<'PY'
import csv
size = ${checkerboardSize}
path = '${csvPathForPython}'

def base_color(r, c):
    return 'Black' if (r + c) % 2 == 0 else 'White'

def build_board(with_move=False):
    board = [[base_color(r, c) for c in range(size)] for r in range(size)]
    if size >= 4:
        white_row = size - 2
        black_row = 1 if size > 2 else 0
        for c in range(size):
            board[white_row][c] = f"White-P {chr(65+c)}{size-white_row}"
            board[black_row][c] = f"Black-P {chr(65+c)}{size-black_row}"
        if with_move:
            from_col = min(4, size - 1)
            from_row = white_row
            to_row = max(0, white_row - 2)
            board[from_row][from_col] = base_color(from_row, from_col)
            board[to_row][from_col] = f"White-P {chr(65+from_col)}{size-to_row} (moved)"
    return board

initial_board = build_board(False)
moved_board = build_board(True)

with open(path, 'w', newline='') as f:
    writer = csv.writer(f)
    writer.writerow(['Initial board'])
    writer.writerows(initial_board)
    writer.writerow([])
    label = 'After move: White pawn advanced two squares' if size >= 4 else 'After move'
    writer.writerow([label])
    writer.writerows(moved_board)

print(path)
PY
open -a "Numbers" "${csvPath}"
`;

  try {
    await runTool(
      'p1_desktop',
      { action: 'open', appId: 'com.apple.Numbers', appName: 'Numbers' },
      'Launching Numbers so I can drop data into a sheet'
    );
  } catch {
    // If desktop open fails, rely on the open command below
  }

  if (terminalId) {
    await runTool(
      'p1_terminal',
      { action: 'type', windowId: terminalId, text: pythonScript, submit_command: true },
      'Generating a checkerboard CSV and opening it in Numbers'
    );
  }

  return { path: csvPath, terminalId };
}

async function main() {
  await narrateAndPause(introLine, 'Narrating Lucas introduction before the showcase runs');
  await narrateAndPause(
    'I will do three things: first open a terminal and run hello world, then open Yahoo News and extract the top headlines with JavaScript, and finally generate a checkerboard in Numbers.',
    'Outlining the terminal, browser, and native app plan',
    1000
  );

  let terminalId: string | undefined;
  try {
    await narrateAndPause(
      'Starting with terminal control: opening a shell window and typing echo hello world.',
      'Narrating the terminal step'
    );
    terminalId = await openTerminalAndHello();
    await speak(
      'That hello world shows direct terminal control, from opening a shell to typing commands.',
      'Explaining the terminal control demo'
    );
  } catch (error) {
    console.warn('Terminal hello demo skipped:', (error as Error)?.message || error);
  }

  let headlines: string[] = [];
  try {
    await narrateAndPause(
      'Next, I will open Yahoo News, wait for the page, and run JavaScript to pull the top five headlines.',
      'Narrating the browser step'
    );
    const news = await fetchYahooHeadlines();
    headlines = news.headlines;
    if (headlines.length) {
      const summary = headlines.map((line, idx) => `${idx + 1}. ${line}`).join('\\n');
      await speak(
        `Here are the top headlines I pulled from Yahoo right now:\\n${summary}`,
        'Sharing the top Yahoo News stories'
      );
      await speak(
        'That was browser automation: navigate, execute JavaScript, and extract what we need.',
        'Explaining the browser control demo'
      );
    } else {
      await speak(
        "Yahoo's front page was quiet, but I can refresh or check another site if you want.",
        'No headlines found fallback'
      );
    }
  } catch (error) {
    console.warn('News demo skipped:', (error as Error)?.message || error);
  }

  try {
    const sheet = await createCheckerboardSheet(terminalId);
    await speak(
      `I dropped a ${checkerboardSize} by ${checkerboardSize} checkerboard CSV at ${sheet.path} and opened it in Numbers.`,
      'Explaining the Numbers checkerboard demo'
    );
    await speak(
      'That showcases native app control: launching Numbers and filling a grid automatically.',
      'Calling out native app automation with Numbers'
    );
  } catch (error) {
    console.warn('Checkerboard demo skipped:', (error as Error)?.message || error);
  }

  await speak(
    'That was a quick tour: terminal control, browser scraping, and native app automation. Want me to keep going?',
    'Wrapping up the Lucas intro showcase'
  );

  console.log('\nLucas intro scenario complete.');
}

void main();
