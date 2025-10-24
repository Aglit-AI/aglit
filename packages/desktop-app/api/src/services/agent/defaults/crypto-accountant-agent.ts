import {
  AgentConfig,
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
  ToolId,
} from '@aglit-ai/types';

const CRYPTO_ACCOUNTANT_BROWSER_PROFILE_ID = DEFAULT_BROWSER_PROFILE_IDS.BLOCKCHAIN_SANDBOX;
const CRYPTO_ACCOUNTANT_TERMINAL_PROFILE_ID = DEFAULT_TERMINAL_PROFILE_IDS.SESSION_HOME_READ_ONLY;

export const CRYPTO_ACCOUNTANT_AGENT: AgentConfig = {
  id: 'crypto-accountant-agent',
  name: 'Crypto Accountant',
  version: 1,
  shortDescription:
    'Cryptocurrency accountant for tracking transactions, analyzing portfolios, calculating taxes, and generating financial reports from blockchain data',
  examplePhrases: [
    {
      phrase:
        'Use https://www.blockchain.com/explorer/transactions/btc/a05e3f8ced611260292c8d13a6dd2367c01daceedbe52294e77c716c0577e690 to make me a table of the last 10 transactions for wallet ids X, Y, and Z showing the hash, fee, from address, to address, and amount. Export it into a CSV for me and open it.',
    },
    {
      phrase:
        'What was the price of Ethereum on October 24th? Can you plot me a per hour chart and render a graph for it on an hourly basis?',
    },
    {
      phrase:
        'For wallet id X, can you calculate my 2025 taxes for short term and long term capital gain? Just show me a simple table.',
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
    '### Best Practices',
    '- Verify all transaction data and addresses before performing calculations',
    '- Always annotate screenshots and data sources for audit trails',
    '- Use structured formats (tables, CSV) for financial data',
    '- Clearly distinguish between short-term and long-term capital gains',
    '- Provide clear summaries with all tax-relevant information',
    '- Create visualizations for complex data when helpful',
    '',
    'Always prioritize accuracy and documentation in all financial analyses and calculations.',
  ].join('\n'),
  isDefault: true,
  categories: ['Default', 'Finance', 'Cryptocurrency'],
  securityConfig: {
    browserProfileId: CRYPTO_ACCOUNTANT_BROWSER_PROFILE_ID,
    terminalProfileId: CRYPTO_ACCOUNTANT_TERMINAL_PROFILE_ID,
  },
  toolIds: [
    // Memory tools
    '1p_system_list_memories',
    '1p_system_view_memory',
    '1p_system_update_memory',
    '1p_system_delete_memory',

    // Asset annotation for proof
    '1p_asset_annotate_asset',

    // Browser tools for blockchain.com research
    '1p_browser_navigate',
    '1p_browser_click',
    '1p_browser_browser_type',
    '1p_browser_close_browser',
    '1p_browser_snapshot',
    '1p_browser_view_logs',
    '1p_browser_execute_javascript',
    '1p_browser_list_tabs',
    '1p_browser_open_tab',
    '1p_browser_close_tab',
    '1p_browser_switch_tab',
    '1p_browser_start_recording',
    '1p_browser_stop_recording',

    // Terminal tools for data processing and CSV generation
    '1p_terminal_open_terminal',
    '1p_terminal_terminal_type',
    '1p_terminal_view_terminal',
    '1p_terminal_close_terminal',
    '1p_terminal_terminal_snapshot',

    // Desktop tools for opening generated files
    '1p_desktop_open_application',
    '1p_desktop_list_applications',
    '1p_desktop_get_displays',
  ] as ToolId[],
};
