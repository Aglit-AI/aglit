import type { AgentConfig, ToolId } from '@aglit-ai/types';

/**
 * Crypto Accountant Agent
 *
 * A specialized agent for cryptocurrency accounting, transaction tracking,
 * portfolio analysis, and tax calculations.
 */

// Profile IDs used by this agent
export const CRYPTO_ACCOUNTANT_PROFILE_IDS = {
  browserProfile: 'browser-profile-blockchain-sandbox',
  terminalProfile: 'terminal-profile-session-home-readonly',
  desktopAppProfile: 'desktop-app-profile-browser-only',
} as const;

export const CRYPTO_ACCOUNTANT_AGENT: AgentConfig = {
  id: 'crypto-accountant-agent',
  name: 'Crypto Accountant',
  version: 3,
  shortDescription:
    'Cryptocurrency accountant for tracking transactions, analyzing portfolios, calculating taxes, and generating financial reports from blockchain data',
  examplePhrases: [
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
  ],
  systemPrompt: [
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
    '- Browser: Blockchain sandbox restricted to major blockchain explorers (blockchain.com, etherscan.io, blockchair.com, btc.com, blockcypher.com, blockstream.info)',
    '- Terminal: Read-only session sandbox for running analysis scripts and generating reports',
    '- Always use the annotation tool to provide proof and documentation for all financial calculations',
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
  ].join('\n'),
  isDefault: true,
  categories: ['Default', 'Finance', 'Cryptocurrency'],
  securityConfig: {
    browserProfileId: CRYPTO_ACCOUNTANT_PROFILE_IDS.browserProfile,
    terminalProfileId: CRYPTO_ACCOUNTANT_PROFILE_IDS.terminalProfile,
    desktopAppProfileId: CRYPTO_ACCOUNTANT_PROFILE_IDS.desktopAppProfile,
  },
  toolIds: [
    // Custom tools for this agent
    'custom_get_satoshi_transactions',

    // Asset annotation for proof
    'p1_asset_annotate_asset',

    // Browser tools for blockchain.com research
    'p1_browser_navigate',
    'p1_browser_view_logs',
    'p1_browser_execute_javascript',
    'p1_browser_list_tabs',
    'p1_browser_open_tab',
    'p1_browser_close_tab',
    'p1_browser_switch_tab',

    // Terminal tools for data processing and CSV generation
    'p1_terminal_open_terminal',
    'p1_terminal_type',
    'p1_terminal_read',
    'p1_terminal_file_write',
    'p1_terminal_file_update',
    'p1_terminal_view_terminal',
    'p1_terminal_close_terminal',

    // Desktop tools for opening generated files and manipulating UI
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
    'p1_desktop_enter',
    'p1_desktop_start_recording',
    'p1_desktop_stop_recording',
  ] as ToolId[],
};
