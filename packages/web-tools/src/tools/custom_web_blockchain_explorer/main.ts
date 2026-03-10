#!/usr/bin/env -S npx ts-node
import type {
  BlockchainExplorerInput,
  BlockchainExplorerOutput,
  ExplorerTransaction,
} from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { runGetTransactionsAction } from './actions/get-transactions';
import { runGetAddressInfoAction } from './actions/get-address-info';

type ExplorerAction = BlockchainExplorerInput['action'];

const DEFAULT_LIMIT = 10;
const DEFAULT_CHAIN = 'eth';

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const num = Number(value);
    if (Number.isFinite(num)) return num;
  }
  return undefined;
};

const parseBool = (value: unknown): boolean => {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return false;
};

type NormalizedInput = {
  action: ExplorerAction;
  address: string;
  chain: 'btc' | 'eth';
  limit: number;
  windowId?: string;
  keepOpen: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'get_transactions') as ExplorerAction;
  const address = parseString(raw.address);
  if (!address) {
    throw new Error('Address is required.');
  }

  const chainRaw = parseString(raw.chain) || DEFAULT_CHAIN;
  const chain = chainRaw === 'btc' ? 'btc' : 'eth';

  const limit = parseNumber(raw.limit);

  return {
    action,
    address,
    chain,
    limit: limit && limit > 0 ? Math.min(limit, 50) : DEFAULT_LIMIT,
    windowId: parseString(raw.windowId),
    keepOpen: parseBool(raw.keepOpen),
  };
};

const getExplorerUrl = (chain: string, address: string): string => {
  if (chain === 'btc') {
    return `https://www.blockchain.com/explorer/addresses/btc/${address}`;
  }
  // Etherscan has better scrape-friendly structure for ETH
  return `https://etherscan.io/address/${address}`;
};

const buildScrapeScript = (limit: number, queriedAddress: string): string => {
  // Script scrapes transaction data from etherscan.io (ETH) or blockchain.com (BTC)
  return `(() => {
    const result = { transactions: [], balance: null, error: null, pageTitle: document.title };
    const queriedAddr = '${queriedAddress.toLowerCase()}';

    try {
      // Get balance from etherscan - look in the balance section
      const balanceEl = document.querySelector('#ContentPlaceHolder1_divSummary .card-body');
      if (balanceEl) {
        const balanceMatch = balanceEl.textContent?.match(/([\\d,.]+)\\s*ETH/);
        if (balanceMatch) result.balance = balanceMatch[0];
      }

      // Find transaction rows in the FIRST table only (etherscan has multiple tables)
      const firstTable = document.querySelector('table');
      const tableRows = firstTable ? firstTable.querySelectorAll('tbody tr') : [];
      const seen = new Set();

      for (const row of tableRows) {
        if (result.transactions.length >= ${limit}) break;

        // Find tx hash link in this row
        const txLink = row.querySelector('a[href*="/tx/0x"]');
        if (!txLink) continue;

        const href = txLink.getAttribute('href') || '';
        const hashMatch = href.match(/\\/tx\\/(0x[a-fA-F0-9]{64})/);
        if (!hashMatch) continue;

        const hash = hashMatch[1];
        if (seen.has(hash)) continue;
        seen.add(hash);

        // Get all cells in this row
        const cells = row.querySelectorAll('td');
        let from = '', to = '', value = '', time = '', block = '', direction = '';

        for (const cell of cells) {
          const text = cell.textContent?.trim() || '';

          // Direction indicator (IN/OUT)
          if (/^(IN|OUT)$/i.test(text)) {
            direction = text.toUpperCase();
          }

          // Time - look for "ago" pattern
          if (!time && /(\\d+)\\s*(sec|min|hr|hour|day|week|month|year)s?\\s*ago/i.test(text)) {
            time = text.match(/(\\d+)\\s*(sec|min|hr|hour|day|week|month|year)s?\\s*ago/i)?.[0] || '';
          }

          // Value - must have digits before ETH (exclude .eth ENS names)
          if (!value && /\\d+\\.?\\d*\\s*ETH(?!\\w)/i.test(text)) {
            const valMatch = text.match(/([\\d,.]+)\\s*ETH(?!\\w)/i);
            if (valMatch) value = valMatch[0];
          }

          // From/To addresses - look for links to /address/
          const addrLinks = cell.querySelectorAll('a[href*="/address/0x"]');
          for (const addrLink of addrLinks) {
            const addrHref = addrLink.getAttribute('href') || '';
            const addrMatch = addrHref.match(/\\/address\\/(0x[a-fA-F0-9]{40})/i);
            if (addrMatch) {
              if (!from) from = addrMatch[1];
              else if (!to) to = addrMatch[1];
            }
          }

          // Also check data-highlight-target for addresses (etherscan uses this)
          const highlightEls = cell.querySelectorAll('[data-highlight-target]');
          for (const el of highlightEls) {
            const addr = el.getAttribute('data-highlight-target') || '';
            if (/^0x[a-fA-F0-9]{40}$/i.test(addr)) {
              if (!from) from = addr;
              else if (!to && addr.toLowerCase() !== from.toLowerCase()) to = addr;
            }
          }

          // Block number
          if (!block && /^\\d{7,}$/.test(text)) {
            block = text;
          }
        }

        // Use queried address as fallback when we only found one address
        // For IN transactions: found address is "from", queried address is "to"
        // For OUT transactions: queried address is "from", found address is "to"
        if (direction === 'IN') {
          // Incoming: sender -> queried address
          if (from && !to) {
            to = queriedAddr;
          }
        } else if (direction === 'OUT') {
          // Outgoing: queried address -> recipient
          if (from && !to) {
            to = from;
            from = queriedAddr;
          } else if (from && to) {
            // Both found, ensure queried is "from"
            if (to.toLowerCase() === queriedAddr) {
              [from, to] = [to, from];
            }
          }
        } else {
          // No direction indicator - try to infer from addresses
          if (from && !to) {
            // If the found address isn't the queried one, queried must be "to"
            if (from.toLowerCase() !== queriedAddr) {
              to = queriedAddr;
            }
          }
        }

        result.transactions.push({
          hash,
          from,
          to,
          value: value || '0 ETH',
          status: 'confirmed',
          time,
          fee: '',
          block
        });
      }

    } catch (e) {
      result.error = e.message || String(e);
    }

    return result;
  })();`;
};

const extractWindowId = (result: any): string | undefined => {
  const root = result?.data || result;
  const resultBlock = root?.result || root?.results || root?.content || root;
  return resultBlock?.windowId || resultBlock?.browserId || resultBlock?.id;
};

const extractJsResult = (result: any): any => {
  const root = result?.data || result;
  const resultBlock = root?.result || root;
  // Handle nested _meta.returnValue from browser execute_javascript
  if (resultBlock?._meta?.returnValue) {
    return resultBlock._meta.returnValue;
  }
  if (resultBlock?.structuredResponse?.result) {
    return resultBlock.structuredResponse.result;
  }
  return resultBlock?.result || resultBlock;
};

async function getTransactions(input: NormalizedInput): Promise<BlockchainExplorerOutput> {
  const explorerUrl = getExplorerUrl(input.chain, input.address);
  console.error('Navigating to:', explorerUrl);

  // Navigate to the address page
  const navResult = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      url: explorerUrl,
      windowId: input.windowId,
      browserType: 'chrome',
    },
    reason: 'Navigate to blockchain explorer address page',
  });

  const windowId = extractWindowId(navResult) || input.windowId;
  console.error('Navigation result windowId:', windowId);

  // Execute scraping script (page should be loaded after navigate returns)
  const scrapeResult = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      code: buildScrapeScript(input.limit, input.address),
      windowId,
    },
    reason: 'Scrape transaction data from blockchain explorer',
  });

  const scraped = extractJsResult(scrapeResult);
  console.error('Scraped data:', JSON.stringify(scraped?.transactions?.length ?? 'null'));

  const transactions: ExplorerTransaction[] = [];
  if (scraped?.transactions && Array.isArray(scraped.transactions)) {
    for (const tx of scraped.transactions) {
      transactions.push({
        hash: tx.hash || '',
        from: tx.from || '',
        to: tx.to || '',
        value: tx.value || '',
        status: tx.status || 'confirmed',
        time: tx.time || '',
        fee: tx.fee || '',
        block: tx.block || '',
      });
    }
  }

  // Close browser if not keeping open
  if (!input.keepOpen && windowId) {
    try {
      // Note: There's no close action, but the window will be reused or closed by the user
    } catch {
      // Ignore close errors
    }
  }

  return {
    success: true,
    action: input.action,
    address: input.address,
    chain: input.chain,
    balance: scraped?.balance || undefined,
    transactions,
    total: transactions.length,
    windowId,
    explorerUrl,
  };
}

async function getAddressInfo(input: NormalizedInput): Promise<BlockchainExplorerOutput> {
  // Same as get_transactions but focuses on balance
  const result = await getTransactions({ ...input, limit: 5 });
  return {
    ...result,
    action: 'get_address_info',
  };
}

const outputJson = (payload: BlockchainExplorerOutput) => {
  console.log(JSON.stringify(finalizeWebToolOutput(payload), null, 2));
};

const main = async () => {
  console.error('Main module loaded');
  let input: NormalizedInput;
  try {
    input = normalizeInput(resolveToolInput());
    console.error('Input parsed:', JSON.stringify(input));
  } catch (error) {
    outputJson({
      success: false,
      action: 'unknown',
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
    return;
  }

  try {
    let result: BlockchainExplorerOutput;

    if (input.action === 'get_transactions') {
      result = await runGetTransactionsAction(() => getTransactions(input));
    } else if (input.action === 'get_address_info') {
      result = await runGetAddressInfoAction(() => getAddressInfo(input));
    } else {
      throw new Error(`Unknown action: ${input.action}`);
    }

    outputJson(result);
    process.exit(0);
  } catch (error) {
    outputJson({
      success: false,
      action: input.action,
      address: input.address,
      chain: input.chain,
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  }
};

main();
