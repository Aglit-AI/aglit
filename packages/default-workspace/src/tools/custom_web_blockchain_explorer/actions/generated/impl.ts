import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type ExplorerAction = 'get_transactions' | 'get_address_info';

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const parsePayload = (result: any): any =>
  result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;

const browserCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 40_000
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action, ...args },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return unwrapToolResult(response) || {};
};

const resolveExplorerUrl = (chain: string, address: string): string => {
  const normalized = chain.toLowerCase() === 'btc' ? 'btc' : 'eth';
  if (normalized === 'btc') {
    return `https://www.blockchain.com/explorer/addresses/btc/${encodeURIComponent(address)}`;
  }
  return `https://etherscan.io/address/${encodeURIComponent(address)}`;
};

const navigateToTab = async (
  context: GeneratedActionContext,
  url: string
): Promise<{ tabId: string; url?: string; title?: string }> => {
  const navResult = await browserCall(
    'navigate',
    {
      openInNewTab: true,
      ...(toNonEmptyString(context.input.browserType)
        ? { browserType: toNonEmptyString(context.input.browserType) }
        : {}),
      ...(toFiniteNumber(context.input.displayNumber) !== undefined
        ? { displayNumber: toFiniteNumber(context.input.displayNumber) }
        : {}),
      openInBackground: true,
      background: true,
      active: false,
      url,
    },
    `${context.toolId}:${context.action}:navigate`,
    45_000
  );

  const tabId = toTabId(navResult?.tabId);
  if (tabId === undefined) {
    throw new Error('Blockchain explorer tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(tabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
  };
};

const extractAddressInfo = async (tabId: string): Promise<{ balance?: string; title?: string }> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const title = normalize(document.title || '');
        const text = normalize(document.body?.innerText || '');
        const balanceMatch = text.match(/(Balance|Total Balance)\s*[:]?\s*([0-9.,]+\s*[A-Z]{2,5})/i);
        return {
          title,
          balance: balanceMatch?.[2] ? normalize(balanceMatch[2]) : undefined,
        };
      })()`,
      timeout: 8_000,
    },
    'custom_web_blockchain_explorer:extract_address_info',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response) || {};
  return {
    balance: toNonEmptyString(payload?.balance),
    title: toNonEmptyString(payload?.title),
  };
};

const extractTransactions = async (
  tabId: string,
  limit: number
): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const seen = new Set();
        const rows = [];
        const links = Array.from(document.querySelectorAll('a[href*="/tx/"]'));

        for (const link of links) {
          if (rows.length >= ${Math.max(1, Math.min(limit, 50))}) break;
          const href = String(link.href || '');
          const hashMatch = href.match(/\/tx\/([^/?#]+)/i);
          const hash = hashMatch?.[1] ? normalize(hashMatch[1]) : undefined;
          if (!hash || seen.has(hash)) continue;
          seen.add(hash);

          const row = link.closest('tr, li, article, div');
          const text = normalize(row?.textContent || '');
          const valueMatch = text.match(/([0-9.,]+\s*(BTC|ETH|USDT|USDC))/i);

          rows.push({
            hash,
            value: valueMatch?.[1] ? normalize(valueMatch[1]) : undefined,
            status: /failed|error/i.test(text) ? 'failed' : /success|confirmed/i.test(text) ? 'confirmed' : undefined,
          });
        }

        return rows;
      })()`,
      timeout: 8_000,
    },
    'custom_web_blockchain_explorer:extract_transactions',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as ExplorerAction;
  const address = toNonEmptyString(context.input.address);
  if (!address) {
    throw new Error('address is required.');
  }

  const chain = toNonEmptyString(context.input.chain) === 'btc' ? 'btc' : 'eth';
  const limitRaw = toFiniteNumber(context.input.limit);
  const limit = limitRaw === undefined ? 10 : Math.max(1, Math.min(50, Math.floor(limitRaw)));
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 600 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const explorerUrl = resolveExplorerUrl(chain, address);
  const nav = await navigateToTab(context, explorerUrl);

  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const info = await extractAddressInfo(nav.tabId);

  if (action === 'get_address_info') {
    return {
      success: true,
      action,
      address,
      chain,
      balance: info.balance,
      explorerUrl,
      url: nav.url ?? explorerUrl,
      title: info.title ?? nav.title,
      tabId: nav.tabId,
      appId: 'blockchain_explorer',
    };
  }

  const transactions = await extractTransactions(nav.tabId, limit);
  return {
    success: true,
    action,
    address,
    chain,
    transactions,
    total: transactions.length,
    explorerUrl,
    url: nav.url ?? explorerUrl,
    title: info.title ?? nav.title,
    tabId: nav.tabId,
    appId: 'blockchain_explorer',
  };
};
