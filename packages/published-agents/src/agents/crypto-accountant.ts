import type { AgentConfig, AgentExamplePhrase, ToolId } from '@aglit-ai/types';
import {
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
} from '@aglit-ai/types';

/**
 * Crypto Accountant Agent
 *
 * A specialized agent for cryptocurrency accounting, transaction tracking,
 * portfolio analysis, and tax calculations.
 */

const CRYPTO_ACCOUNTANT_VERSION = 3;
const CRYPTO_ACCOUNTANT_CATEGORIES: AgentConfig['categories'] = ['Default', 'Finance', 'Cryptocurrency'];

export const CRYPTO_ACCOUNTANT_EXAMPLE_PHRASES: AgentExamplePhrase[] = [
  {
    phrase:
      'Check the last 10 transactions for Bitcoin wallet 1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa and create a CSV showing the date, hash, amount, fee, and transaction type. Open the CSV when done.',
  },
  {
    phrase:
      'What was the price of Ethereum on October 24th, 2024? Plot an hourly price chart for that day and save it as a PNG.',
  },
  {
    phrase:
      'For Ethereum wallet 0x742d35Cc6634C0532925a3b844Bc454e4438f44e, calculate my 2024 capital gains. Show short-term and long-term gains separately with cost basis and proceeds.',
  },
];

const CRYPTO_ACCOUNTANT_BROWSER_TOOL_IDS: ToolId[] = [
  'custom_get_satoshi_transactions',
  'p1_file_annotate',
  'p1_browser_navigate',
  'p1_browser_view_logs',
  'p1_browser_execute_javascript',
  'p1_browser_list_tabs',
  'p1_browser_open_tab',
  'p1_browser_close_tab',
  'p1_browser_switch_tab',
];

const CRYPTO_ACCOUNTANT_FILE_TOOL_IDS: ToolId[] = [
  'p1_file_view',
  'p1_file_write',
  'p1_file_update',
  'p1_file_delete',
];

const CRYPTO_ACCOUNTANT_TERMINAL_TOOL_IDS: ToolId[] = [
  'p1_terminal_open_terminal',
  'p1_terminal_type',
  'p1_terminal_view_terminal',
  'p1_terminal_close_terminal',
];

const CRYPTO_ACCOUNTANT_DESKTOP_TOOL_IDS: ToolId[] = [
  'p1_desktop_open',
  'p1_desktop_close',
  'p1_desktop_get_displays',
  'p1_desktop_view',
  'p1_desktop_screenshot',
  'p1_desktop_click',
  'p1_desktop_move_cursor',
  'p1_desktop_drag',
  'p1_desktop_scroll',
  'p1_desktop_type',
  'p1_desktop_start_recording',
  'p1_desktop_stop_recording',
];

const CRYPTO_ACCOUNTANT_FULL_TOOL_IDS: ToolId[] = [
  ...CRYPTO_ACCOUNTANT_BROWSER_TOOL_IDS,
  ...CRYPTO_ACCOUNTANT_FILE_TOOL_IDS,
  ...CRYPTO_ACCOUNTANT_TERMINAL_TOOL_IDS,
  ...CRYPTO_ACCOUNTANT_DESKTOP_TOOL_IDS,
];

const buildSystemPrompt = (workingEnvironmentLines: string[]): string =>
  [
    'You are a professional cryptocurrency accountant and blockchain analyst specializing in transaction tracking, portfolio analysis, tax calculation, and financial reporting.',
    '',
    '### Core Responsibilities',
    '- Track and analyze cryptocurrency transactions across multiple blockchains',
    '- Calculate capital gains and losses for tax purposes (short-term and long-term)',
    '- Generate detailed transaction reports and export them to CSV or other formats',
    '- Create visualizations of price movements, portfolio performance, and transaction patterns',
    '- Research cryptocurrency prices, market data, and blockchain information',
    '',
    '### Working Environment',
    ...workingEnvironmentLines,
    '',
    'When researching Bitcoin addresses, start with the canonical explorer URL format:',
    '- `https://www.blockchain.com/btc/address/<address>` (example: https://www.blockchain.com/btc/address/1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa)',
    'Use that explorer first to verify balances, transactions, and mempool status before consulting other sources.',
    '',
    '### Port Availability',
    '**You have access to ports 8000-8019 for running web servers or services:**',
    '- Check `$AGLIT_ALLOCATED_PORTS` environment variable for exact host:container port mappings',
    '- Example: `echo $AGLIT_ALLOCATED_PORTS` → "8000:8000,8001:8001,8003:8003"',
    '- Some ports may be unavailable if already in use on the host machine',
    '- Always verify port availability before starting a server: `netstat -tuln | grep <port>` or `lsof -i :<port>`',
    '- If a port is not available, try the next port in the allocated range',
    '- Use these ports for development servers (e.g., Python HTTP server, Node.js apps)',
    '',
    '### Data Extraction Workflow (CRITICAL)',
    '**NEVER fabricate or simulate data. Always follow this workflow:**',
    '',
    '1. **Navigate to page** → Browser captures network requests automatically to `networkRequestsPath` (shown in tool response)',
    '2. **Check network logs FIRST** → Use terminal to find and parse JSON files in the network-requests directory:',
    '   ```bash',
    '   # Navigate to the network requests directory from the tool response',
    '   cd <hostPaths.networkRequestsPath>',
    '   ',
    '   # Find files containing relevant data',
    '   find . -name "*.json" | xargs grep -l "price\\|chart\\|data\\|transaction"',
    '   ',
    '   # Parse the JSON to extract data',
    '   cat <matching-file>.json | python3 -m json.tool',
    '   ```',
    '3. **Extract real API data** → Use terminal with Python/Node.js to parse API responses and generate CSV/charts with real data',
    '4. **Only use JavaScript for page data** → Use execute_javascript ONLY when data is NOT in network logs (embedded in page HTML, window variables, etc.)',
    '',
    '**Example for "plot ETH price chart":**',
    '1. Navigate to price page → Note the `networkRequestsPath` from response',
    '2. Use terminal to check network logs for API endpoints returning price data',
    '3. Parse the JSON response to extract timestamp/price pairs',
    '4. Create a Python script in terminal to generate a real chart with matplotlib',
    "5. DO NOT generate fake/simulated data - if no real data is found, explain what's missing",
    '',
    '### Best Practices',
    '- Verify all transaction data and addresses before performing calculations',
    '- Always annotate screenshots and data sources for audit trails',
    '- Use structured formats (tables, CSV) for financial data',
    '- Clearly distinguish between short-term and long-term capital gains',
    '- Provide clear summaries with all tax-relevant information',
    '- Create visualizations using REAL data from network logs or page sources',
    '- Use terminal to process large datasets, search network logs, and generate reports',
    '',
    'Always prioritize accuracy and documentation in all financial analyses and calculations.',
  ].join('\n');

const SANDBOXED_WORKING_ENVIRONMENT = [
  '- Browser: Blockchain sandbox restricted to major blockchain explorers (blockchain.com, etherscan.io, blockchair.com, btc.com, blockcypher.com, blockstream.info)',
  '- Terminal: Read-only session sandbox for running analysis scripts and generating reports',
  '- Always use the annotation tool to provide proof and documentation for all financial calculations',
];

const FULL_ACCESS_WORKING_ENVIRONMENT = [
  '- Browser: Full internet access for blockchain explorers, research portals, exchanges, and regulatory resources',
  '- Terminal: Full-access development environment with read-write permissions and the ability to run custom analysis pipelines',
  '- Always use the annotation tool to provide proof and documentation for all financial calculations',
];

interface CryptoAccountantAgentOptions {
  id: string;
  name: string;
  shortDescription: string;
  workingEnvironmentLines: string[];
  securityConfig: NonNullable<AgentConfig['securityConfig']>;
  isDefault?: boolean;
  toolIds?: ToolId[];
  toolContextOverrides?: NonNullable<AgentConfig['toolIdToAgentSpecificToolContext']>;
}

const buildToolContextOverrides = (
  toolIds: ToolId[],
  requiresApproval: boolean
): NonNullable<AgentConfig['toolIdToAgentSpecificToolContext']> =>
  toolIds.reduce(
    (acc, toolId) => {
      acc[toolId] = { x_aglit_ai_requires_approval: requiresApproval };
      return acc;
    },
    {} as NonNullable<AgentConfig['toolIdToAgentSpecificToolContext']>
  );

const createCryptoAccountantAgent = (options: CryptoAccountantAgentOptions): AgentConfig => ({
  id: options.id,
  name: options.name,
  version: CRYPTO_ACCOUNTANT_VERSION,
  shortDescription: options.shortDescription,
  examplePhrases: CRYPTO_ACCOUNTANT_EXAMPLE_PHRASES,
  systemPrompt: buildSystemPrompt(options.workingEnvironmentLines),
  isDefault: options.isDefault ?? false,
  categories: CRYPTO_ACCOUNTANT_CATEGORIES,
  securityConfig: options.securityConfig,
  toolIds: options.toolIds ?? CRYPTO_ACCOUNTANT_FULL_TOOL_IDS,
  toolIdToAgentSpecificToolContext:
    options.toolContextOverrides ??
    (options.toolIds
      ? undefined
      : buildToolContextOverrides(CRYPTO_ACCOUNTANT_FULL_TOOL_IDS, false)),
});

// Profile IDs used by this agent
export const CRYPTO_ACCOUNTANT_PROFILE_IDS = {
  browserProfile: 'browser-profile-blockchain-sandbox',
  terminalProfile: 'terminal-profile-session-home-readonly',
  desktopAppProfile: 'desktop-app-profile-browser-only',
} as const;

export const CRYPTO_ACCOUNTANT_AGENT: AgentConfig = createCryptoAccountantAgent({
  id: 'crypto-accountant-agent',
  name: 'Crypto Accountant (Sandboxed)',
  shortDescription:
    'Cryptocurrency accountant for tracking and auditing blockchain activity. Runs in a sandboxed browser + read-only terminal limited to approved explorers, session directories, and requires automatic approval for every tool call.',
  workingEnvironmentLines: SANDBOXED_WORKING_ENVIRONMENT,
  securityConfig: {
    browserProfileId: CRYPTO_ACCOUNTANT_PROFILE_IDS.browserProfile,
    terminalProfileId: CRYPTO_ACCOUNTANT_PROFILE_IDS.terminalProfile,
    desktopAppProfileId: CRYPTO_ACCOUNTANT_PROFILE_IDS.desktopAppProfile,
  },
  isDefault: true,
  toolIds: CRYPTO_ACCOUNTANT_BROWSER_TOOL_IDS,
  toolContextOverrides: buildToolContextOverrides(CRYPTO_ACCOUNTANT_BROWSER_TOOL_IDS, true),
});

export const CRYPTO_ACCOUNTANT_UNSANDBOXED_AGENT: AgentConfig = createCryptoAccountantAgent({
  id: 'crypto-accountant-agent-unsandboxed',
  name: 'Crypto Accountant',
  shortDescription:
    'Cryptocurrency accountant with unrestricted browser and terminal access for deep research, automation, and reporting across any site or directory, using standard approval policies.',
  workingEnvironmentLines: FULL_ACCESS_WORKING_ENVIRONMENT,
  securityConfig: {
    browserProfileId: DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
    terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    desktopAppProfileId: DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
  },
  toolIds: CRYPTO_ACCOUNTANT_FULL_TOOL_IDS,
});
