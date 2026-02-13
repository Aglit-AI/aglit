#!/usr/bin/env -S npx ts-node
import { executeTool as execTool } from '@aglit-ai/sdk';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Prefer explicit port overrides; default to 49117 (prod) and override for dev via env.
const serverPort = process.env.SERVER_PORT || process.env.PORT || '49117';
// Prefer IPv6 loopback (matches dev app binding), fallback is overrideable via env.
const baseHost = process.env.AGLIT_HOST || '[::1]';
const baseUrl =
  process.env.AGLIT_DESKTOP_BASE_URL ||
  process.env.AGLIT_BASE_URL ||
  `http://${baseHost}:${serverPort}`;
const agentId = process.env.AGENT_ID || 'root-agent';
const apiKey =
  process.env.PUBLIC_CHAT_API_KEY ||
  process.env.AGLIT_CHAT_API_KEY ||
  process.env.AGLIT_API_KEY ||
  '';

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
    const parsedContext =
      process.env.CONTEXT && process.env.CONTEXT.trim() ? JSON.parse(process.env.CONTEXT) : null;
    const fromContext =
      parsedContext && typeof parsedContext.sessionId === 'string' ? parsedContext.sessionId : null;
    if (fromContext && fromContext.trim()) {
      return fromContext.trim();
    }
  } catch {
    // ignore
  }
  return 'scenario-blockchain-demo';
})();

const context = (() => {
  try {
    return process.env.CONTEXT ? JSON.parse(process.env.CONTEXT) : {};
  } catch (error) {
    console.warn('Failed to parse CONTEXT env, using empty object', error);
    return {};
  }
})();

const introPhrase =
  process.env.INTRO_PHRASE ||
  context.introPhrase ||
  context.descriptionPhrase ||
  'Hey Leo, sorry for the delay. I wanted to show how we track wallet activity.';
const lucasIntro =
  'My name is Lucas. I run on your desktop to help debug missing transactions. For this demo I am running remotely.';
const explorerUrl =
  process.env.EXPLORER_URL || context.explorerUrl || 'https://www.blockchain.com/explorer';
const address =
  process.env.ADDRESS ||
  context.address ||
  // Public high-activity wallet (Vitalik's address)
  '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const sheetUrl =
  process.env.SHEET_URL ||
  context.sheetUrl ||
  'https://docs.google.com/spreadsheets/d/1jJUUnX8oL9asL7wt1S1lD-gOzL0krgRqkpRXGhEFA5I/edit?gid=0#gid=0';

type TxRow = {
  Hash: string;
  From: string;
  To: string;
  Value: string;
  Status: string;
  Time: string;
};

function buildMarkdownTable(rows: TxRow[]): string {
  if (!rows.length) return 'No transactions yet.';
  const headers = Object.keys(rows[0]);
  const headerLine = `| ${headers.join(' | ')} |`;
  const divider = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows
    .map(row => `| ${headers.map(key => (row as any)[key] ?? '').join(' | ')} |`)
    .join('\n');
  return `${headerLine}\n${divider}\n${body}`;
}

function buildTsv(rows: TxRow[]): string {
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  const headerLine = headers.join('\t');
  const body = rows.map(row => headers.map(key => (row as any)[key] ?? '').join('\t')).join('\n');
  return `${headerLine}\n${body}`;
}

function shortHash(hash: string): string {
  if (!hash) return '';
  if (hash.length <= 10) return hash;
  return `${hash.slice(0, 6)}...${hash.slice(-4)}`;
}

function normalizeScrapedRows(raw: any): TxRow[] {
  const rows: TxRow[] = [];
  if (!raw || !Array.isArray(raw.rows)) return rows;
  for (const entry of raw.rows) {
    const hash = String(entry.hash || entry.Hash || '').trim();
    const from = String(entry.from || entry.From || '').trim();
    const to = String(entry.to || entry.To || '').trim();
    const value = String(entry.value || entry.Value || '').trim();
    const status = String(entry.status || entry.Status || '').trim();
    const time = String(entry.time || entry.Time || '').trim();
    if (!hash) continue;
    rows.push({
      Hash: hash,
      From: from,
      To: to,
      Value: value,
      Status: status,
      Time: time,
    });
  }
  return rows;
}

function buildExplorerScrapeTable(scraped: TxRow[]): string | undefined {
  if (!scraped.length) return undefined;
  return buildMarkdownTable(scraped.slice(0, 10));
}

function buildFinalizeMarkdown(missing: TxRow | null): string {
  const header = `| Hash | Status | Value |\n| --- | --- | --- |`;
  if (!missing) {
    return `${header}\n| (none) | - | - |`;
  }
  return `${header}\n| ${shortHash(missing.Hash)} | ${missing.Status} | ${missing.Value} |`;
}

function buildMissingPrompt(opts: {
  address: string;
  explorerUrl: string;
  sheetUrl: string;
  onChainTable: string;
  sheetTable: string;
  explorerTable?: string;
}): string {
  const { address, explorerUrl, sheetUrl, onChainTable, sheetTable, explorerTable } = opts;
  return [
    `I opened ${explorerUrl} for wallet ${address} and staged a trimmed list into the sheet at ${sheetUrl}.`,
    explorerTable ? 'Here is what I scraped from the explorer:' : 'Explorer scrape not available.',
    explorerTable || '',
    'Here are the on-chain transactions:',
    onChainTable,
    '',
    'Here is the sheet content (one intentionally removed):',
    sheetTable,
    '',
    'Which transactions are missing from the sheet compared to the on-chain list? Reply with the missing hashes and statuses only.',
  ].join('\n');
}

async function runTool(name: string, args: Record<string, unknown>, reason: string): Promise<any> {
  const requestId = `scenario-${Date.now().toString(36)}`;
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

  return execTool({
    baseUrl,
    agentId,
    headers: apiKey ? { 'x-api-key': apiKey } : undefined,
    request,
  });
}

function extractWindowId(result: any): string | undefined {
  const root = result?.data || result;
  const resultBlock = (root as any)?.result || (root as any)?.results || (root as any)?.content;
  return resultBlock?.windowId || resultBlock?.browserId || resultBlock?.id;
}

function extractToolResult(result: any): any {
  const root = result?.data || result;
  return root?.result || root?.results || root?.content || root;
}

async function fetchTransactionsFromBlockchainExplorer(
  walletAddress: string,
  limit = 5
): Promise<TxRow[]> {
  try {
    console.log(`Fetching transactions for ${walletAddress} from blockchain.com explorer...`);
    const result = await runTool(
      'custom_web_blockchain_explorer',
      {
        action: 'get_transactions',
        address: walletAddress,
        chain: 'eth',
        limit,
        keepOpen: true, // Keep browser open for the demo
      },
      'Fetching wallet transactions from blockchain.com explorer'
    );

    const data = extractToolResult(result);
    if (!data?.success || !Array.isArray(data.transactions)) {
      console.warn(
        'Blockchain explorer fetch failed or returned no transactions:',
        data?.error || 'unknown error'
      );
      return [];
    }

    return data.transactions.map((tx: any) => ({
      Hash: tx.hash || '',
      From: tx.from || '',
      To: tx.to || '',
      Value: tx.value || '0 ETH',
      Status: tx.status || 'confirmed',
      Time: tx.time || '',
    }));
  } catch (error) {
    console.warn('Failed to fetch from blockchain explorer:', (error as Error)?.message || error);
    return [];
  }
}

// Fallback hardcoded transactions in case Etherscan API fails
function getHardcodedTransactions(): TxRow[] {
  return [
    {
      Hash: '0x4c1ab77680da82cc24d2d17f3ad6e8653ac17a1e8c5c2e5df7ca0f0b1e5c1c0a',
      From: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
      To: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
      Value: '1.25 ETH',
      Status: 'confirmed',
      Time: '2024-12-01 11:42 UTC',
    },
    {
      Hash: '0x0b8e8d0e2f0b4f83c03f5a96ea5b83b6c7e5c5a0d3f9c9e0b9a7e6c5d4f3b2a1',
      From: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
      To: '0x5a52E96BAcdaBb82fd05763E25335261B270Efcb',
      Value: '3.40 ETH',
      Status: 'confirmed',
      Time: '2024-12-01 11:10 UTC',
    },
    {
      Hash: '0x7d2c9b8a1e6f5d4c3b2a19081726354433221100ffeeddccbbaa998877665544',
      From: '0x863b49ae97c3D2a87Fd43186dfd921F42783c853',
      To: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
      Value: '0.78 ETH',
      Status: 'confirmed',
      Time: '2024-12-01 10:22 UTC',
    },
    {
      Hash: '0x3af2c1b0a9f8e7d6c5b4a391827364554433221100ffeeddccbbaa9988776655',
      From: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
      To: '0x4E83362442B8d1beC281594cEa3050c8EB01311C',
      Value: '2.05 ETH',
      Status: 'confirmed',
      Time: '2024-12-01 09:58 UTC',
    },
    {
      Hash: '0x4444c0de0000ffff1111aaaa2222bbbb3333cccc4444dddd5555eeee6666aa',
      From: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
      To: '0x9999888877776666555544443333222211110000',
      Value: '1.80 ETH',
      Status: 'confirmed',
      Time: '2024-12-01 09:30 UTC',
    },
  ];
}

async function main() {
  // Fetch real transactions from blockchain.com explorer, fall back to hardcoded if scraping fails
  let onChainTransactions = await fetchTransactionsFromBlockchainExplorer(address, 5);
  const usedLiveData = onChainTransactions.length > 0;

  if (!usedLiveData) {
    console.log('Using fallback hardcoded transactions (blockchain explorer scrape unavailable)');
    onChainTransactions = getHardcodedTransactions();
  } else {
    console.log(
      `Fetched ${onChainTransactions.length} live transactions from blockchain.com explorer`
    );
  }

  // Ensure we have at least 2 transactions for the demo
  if (onChainTransactions.length < 2) {
    console.log('Not enough transactions, using fallback data');
    onChainTransactions = getHardcodedTransactions();
  }

  const removedTx = onChainTransactions[onChainTransactions.length - 1];
  const sheetTransactions = onChainTransactions.filter(tx => tx.Hash !== removedTx.Hash);
  const sheetTsv = buildTsv(sheetTransactions);
  const onChainTable = buildMarkdownTable(onChainTransactions);
  const sheetTable = buildMarkdownTable(sheetTransactions);
  let explorerScraped: TxRow[] = [];
  let sheetScraped: TxRow[] = [];

  try {
    await runTool(
      'p1_avatar',
      { action: 'speak', text: introPhrase, use_cached: true },
      'Narrating the blockchain walkthrough intro (on-screen)'
    );
    await runTool(
      'p1_avatar',
      { action: 'speak', text: lucasIntro, use_cached: true },
      'Introducing Lucas and the remote demo context'
    );
  } catch (error) {
    console.warn('Avatar narration skipped:', (error as Error)?.message || error);
  }

  // Step 1: open spreadsheet and zoom in
  let sheetWindowId: string | undefined;
  try {
    const navSheet = await runTool(
      'p1_browser',
      { action: 'navigate', url: sheetUrl, browserType: 'chrome' },
      'Opening the shared spreadsheet to stage the demo data'
    );
    sheetWindowId = extractWindowId(navSheet) || sheetWindowId;
  } catch (error) {
    console.warn('Spreadsheet navigate failed:', (error as Error)?.message || error);
  }

  await sleep(800);

  if (sheetWindowId) {
    const overlayJs = `(async () => {
      const rows = ${JSON.stringify(sheetTransactions)};
      const removed = ${JSON.stringify(removedTx)};
      const tsv = ${JSON.stringify(sheetTsv)};
      const zoomLevel = 1.3;
      document.body.style.zoom = String(zoomLevel);
      const existing = document.getElementById('scenario-blockchain-overlay');
      if (existing) existing.remove();
      const container = document.createElement('div');
      container.id = 'scenario-blockchain-overlay';
      container.style.position = 'fixed';
      container.style.right = '16px';
      container.style.bottom = '16px';
      container.style.background = 'rgba(8, 12, 26, 0.95)';
      container.style.color = '#e6edf7';
      container.style.padding = '12px 14px';
      container.style.borderRadius = '12px';
      container.style.boxShadow = '0 8px 28px rgba(0,0,0,0.35)';
      container.style.fontFamily = 'Inter, system-ui, -apple-system, sans-serif';
      container.style.maxWidth = '420px';
      container.style.zIndex = '2147483647';
      const title = document.createElement('div');
      title.textContent = 'Sheet data ready - one tx removed';
      title.style.fontWeight = '600';
      title.style.marginBottom = '6px';
      container.appendChild(title);
      const note = document.createElement('div');
      note.textContent = removed ? 'Missing hash: ' + (removed.Hash || removed.hash || '') : 'Nothing removed';
      note.style.fontSize = '12px';
      note.style.opacity = '0.85';
      container.appendChild(note);
      const list = document.createElement('div');
      list.style.fontSize = '12px';
      list.style.marginTop = '8px';
      list.style.whiteSpace = 'pre-wrap';
      list.textContent = rows.map(r => (r.Hash || '').slice(0, 10) + ' - ' + (r.Value || '') + ' - ' + (r.Status || '')).join('\\n');
      container.appendChild(list);
      document.body.appendChild(container);
      let clipboard = 'skipped';
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(tsv);
          clipboard = 'copied';
        } else {
          clipboard = 'unsupported';
        }
      } catch (error) {
        clipboard = 'failed';
      }
      return { zoom: document.body.style.zoom, clipboard };
    })();`;
    try {
      await runTool(
        'p1_browser',
        { action: 'execute_javascript', code: overlayJs, windowId: sheetWindowId },
        'Zooming the sheet and staging data on the clipboard'
      );
    } catch (error) {
      console.warn('Overlay injection failed:', (error as Error)?.message || error);
    }

    const pasteJs = `(async () => {
      const tsv = ${JSON.stringify(sheetTsv)};
      const grid = document.querySelector('[role=\"grid\"]');
      const firstCell = grid ? grid.querySelector('[role=\"gridcell\"]') : null;
      const clickTarget = firstCell || document.body;
      if (clickTarget instanceof HTMLElement) clickTarget.click();
      let clipboard = 'skipped';
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(tsv);
          clipboard = 'copied';
        }
      } catch (err) {
        clipboard = 'failed';
      }
      try {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.focus();
        }
        const evt = new ClipboardEvent('paste', {
          clipboardData: new DataTransfer(),
          bubbles: true,
          cancelable: true,
        });
        evt.clipboardData?.setData('text/plain', tsv);
        document.dispatchEvent(evt);
      } catch (err) {
        // ignore paste emulation failures
      }
      return { clipboard };
    })();`;
    try {
      await runTool(
        'p1_browser',
        { action: 'execute_javascript', code: pasteJs, windowId: sheetWindowId },
        'Pasting trimmed transactions into the sheet'
      );
    } catch (error) {
      console.warn('Spreadsheet paste attempt failed:', (error as Error)?.message || error);
    }

    // Scrape the sheet grid (best effort) to verify rows were populated
    const sheetScrapeJs = `(() => {
      const rows = [];
      const grid = document.querySelector('[role=\"grid\"]');
      if (!grid) return { rows: [] };
      const cells = Array.from(grid.querySelectorAll('[role=\"row\"]')).slice(0, 6);
      for (const row of cells) {
        const cols = Array.from(row.querySelectorAll('[role=\"gridcell\"]')).map(td => td.textContent?.trim() || '');
        if (!cols.length) continue;
        rows.push({
          hash: cols[0] || '',
          from: cols[1] || '',
          to: cols[2] || '',
          value: cols[3] || '',
          status: cols[4] || '',
          time: cols[5] || '',
        });
      }
      return { rows };
    })();`;
    try {
      const sheetResult = await runTool(
        'p1_browser',
        { action: 'execute_javascript', code: sheetScrapeJs, windowId: sheetWindowId },
        'Scraping sheet grid to confirm populated rows'
      );
      sheetScraped = normalizeScrapedRows(sheetResult?.result || sheetResult?.data || sheetResult);
    } catch (error) {
      console.warn('Sheet scrape failed:', (error as Error)?.message || error);
    }
  }

  // Step 2: open blockchain explorer directly to the address page
  // blockchain.com format: /explorer/addresses/eth/{address}
  const addressExplorerUrl = explorerUrl.includes('blockchain.com')
    ? `https://www.blockchain.com/explorer/addresses/eth/${address}`
    : `${explorerUrl}/addresses/eth/${address}`;

  let explorerWindowId: string | undefined;
  try {
    const nav = await runTool(
      'p1_browser',
      { action: 'navigate', url: addressExplorerUrl, browserType: 'chrome' },
      'Opening the blockchain explorer to compare against the sheet'
    );
    explorerWindowId = extractWindowId(nav) || explorerWindowId;
  } catch (error) {
    console.warn('Blockchain explorer navigate failed:', (error as Error)?.message || error);
  }

  await sleep(2000); // Wait for blockchain.com to load transaction data

  if (explorerWindowId) {
    // Scrape the blockchain.com transaction table
    const scrapeJs = `(() => {
      const rows = [];
      // blockchain.com uses various table/card structures
      const tableRows = document.querySelectorAll('table tbody tr, [class*="transaction-row"], [class*="TransactionRow"]');
      for (const tr of tableRows) {
        const cells = tr.querySelectorAll('td');
        const links = tr.querySelectorAll('a');

        // Extract hash from link
        let hash = '';
        for (const link of links) {
          const href = link.getAttribute('href') || '';
          if (href.includes('/tx/') || href.includes('/transactions/')) {
            hash = link.textContent?.trim() || href.split('/').pop() || '';
            break;
          }
        }
        if (!hash && cells[0]) {
          hash = cells[0].textContent?.trim() || '';
        }
        if (!hash || hash.toLowerCase().includes('hash')) continue;

        // Extract other fields from cell content
        const cellTexts = Array.from(cells).map(c => c.textContent?.trim() || '');
        let value = '', time = '', from = '', to = '';

        for (const text of cellTexts) {
          if (/\\d+\\.\\d+\\s*(ETH|BTC)/i.test(text) && !value) value = text;
          else if (/ago|\\d{4}/i.test(text) && !time) time = text;
          else if (/^0x[a-fA-F0-9]{6,}/.test(text)) {
            if (!from) from = text;
            else if (!to) to = text;
          }
        }

        rows.push({ hash: hash.slice(0, 66), from, to, value, status: 'confirmed', time });
        if (rows.length >= 10) break;
      }
      return { rows };
    })();`;
    try {
      const scraped = await runTool(
        'p1_browser',
        { action: 'execute_javascript', code: scrapeJs, windowId: explorerWindowId },
        'Scraping blockchain.com transaction table for comparison'
      );
      explorerScraped = normalizeScrapedRows(scraped?.result || scraped?.data || scraped);
    } catch (error) {
      console.warn('Explorer scrape failed:', (error as Error)?.message || error);
    }
  }

  await sleep(600);

  try {
    const dataSourceNote = usedLiveData
      ? 'I fetched live transactions from the blockchain explorer'
      : 'I used sample transaction data';
    await runTool(
      'p1_avatar',
      {
        action: 'speak',
        text: `${dataSourceNote}. I removed ${shortHash(
          removedTx.Hash
        )} from the sheet so we can compare and find the missing transaction.`,
      },
      'Calling out the removed transaction for the sheet demo (on-screen)'
    );
  } catch (error) {
    console.warn('Avatar summary skipped:', (error as Error)?.message || error);
  }

  console.log('\n## On-chain transactions\n');
  console.log(onChainTable);
  console.log('\n## Spreadsheet payload (one removed)\n');
  console.log(sheetTable);
  console.log('\nRemoved transaction for comparison:', removedTx.Hash);
  const explorerTable = buildExplorerScrapeTable(explorerScraped);
  if (explorerTable) {
    console.log('\n## Explorer scrape (first 10 rows)\n');
    console.log(explorerTable);
  }
  const missingTxMarkdown = buildFinalizeMarkdown(removedTx);
  const sheetScrapeTable = buildExplorerScrapeTable(sheetScraped);
  if (sheetScrapeTable) {
    console.log('\n## Sheet scrape (first rows)\n');
    console.log(sheetScrapeTable);
  }

  // Send a follow-up chat so the LLM can reason over the explorer vs sheet data.
  const followUpPrompt = buildMissingPrompt({
    address,
    explorerUrl,
    sheetUrl,
    onChainTable,
    sheetTable,
    explorerTable,
  });

  try {
    await runTool(
      'p1_chat',
      {
        action: 'send_message',
        message: followUpPrompt,
        agent_id: agentId,
        session_id: scenarioSessionId,
        enable_agent_mode: true,
        await_response: true,
      },
      'Requesting a missing-transaction summary after staging the sheet'
    );

    await runTool(
      'p1_chat',
      {
        action: 'send_message',
        message: 'Which transactions are missing?',
        agent_id: agentId,
        session_id: scenarioSessionId,
        await_response: true,
      },
      'Follow-up: explicitly ask which transactions are missing'
    );
    await runTool(
      'p1_chat',
      {
        action: 'send_message',
        message: `Missing transaction (removed from sheet):\n${missingTxMarkdown}`,
        agent_id: agentId,
        session_id: scenarioSessionId,
        await_response: true,
      },
      'Finalize with missing transaction table'
    );
  } catch (error) {
    console.warn('Chat follow-up failed:', (error as Error)?.message || error);
  }

  try {
    await runTool(
      'p1_avatar',
      {
        action: 'speak',
        text: `Based on the explorer and sheet, the missing transaction is ${shortHash(removedTx.Hash)}.`,
      },
      'Narrating the missing transaction after chat follow-up'
    );
  } catch (error) {
    console.warn('Avatar missing-tx callout skipped:', (error as Error)?.message || error);
  }

  console.log('\nScenario complete.');
}

void main();
