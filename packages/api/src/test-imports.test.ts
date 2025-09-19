import { describe, it, expect } from '@jest/globals';
import { BrowseWebsiteTool } from './tools/providers/browser/tools/browse-website';
import { BrowserAnalysisTool } from './tools/providers/browser/tools/browser-analysis';
import { SearchNetworkLogsTool } from './tools/providers/browser/tools/search-network-logs';
import { ExtractPageContentTool } from './tools/providers/browser/tools/extract-page-content';
import { ExecuteJavaScriptTool } from './tools/providers/browser/tools/execute-javascript';
import { GetConsoleLogsTool } from './tools/providers/browser/tools/get-console-logs';

describe('Tool Import Test', () => {
  it('should import all tools successfully', () => {
    const tools = [
      { name: 'BrowseWebsiteTool', cls: BrowseWebsiteTool },
      { name: 'BrowserAnalysisTool', cls: BrowserAnalysisTool },
      { name: 'SearchNetworkLogsTool', cls: SearchNetworkLogsTool },
      { name: 'ExtractPageContentTool', cls: ExtractPageContentTool },
      { name: 'ExecuteJavaScriptTool', cls: ExecuteJavaScriptTool },
      { name: 'GetConsoleLogsTool', cls: GetConsoleLogsTool }
    ];

    for (const tool of tools) {
      console.log(`${tool.name}: ${tool.cls ? '✅' : '❌'} ${tool.cls ? `(${tool.cls.name})` : '(undefined)'}`);
      expect(tool.cls).toBeDefined();
      expect(tool.cls.name).toBeDefined();
    }
  });
});