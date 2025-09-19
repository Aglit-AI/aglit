require('reflect-metadata');
const { BrowseWebsiteTool } = require('./dist/tools/providers/browser/tools/browse-website');
const { BrowserAnalysisTool } = require('./dist/tools/providers/browser/tools/browser-analysis');
const { SearchNetworkLogsTool } = require('./dist/tools/providers/browser/tools/search-network-logs');
const { ExtractPageContentTool } = require('./dist/tools/providers/browser/tools/extract-page-content');
const { ExecuteJavaScriptTool } = require('./dist/tools/providers/browser/tools/execute-javascript');
const { GetConsoleLogsTool } = require('./dist/tools/providers/browser/tools/get-console-logs');

console.log('Testing tool imports...');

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
  if (tool.cls) {
    try {
      const instance = new tool.cls();
      console.log(`  Instance: ✅ id="${instance.id}" name="${instance.name}"`);
    } catch (error) {
      console.log(`  Instance: ❌ ${error.message}`);
    }
  }
}