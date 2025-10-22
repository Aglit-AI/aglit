export const MOCK_CLI_RESPONSES = {
  claude: {
    version: 'Claude CLI 0.3.0',
    mcpList: `Server Name        | Status | Tools
aglit-source-verifier-agent | Active | 1p_asset_annotate_asset, browse_website, terminal_open_terminal
aglit-executive-assistant | Active | google_drive_list, google_drive_read_file, conversation_complete`,
    mcpAdd: 'Successfully added MCP server: aglit-test-agent',
    mcpRemove: 'Successfully removed MCP server: aglit-test-agent',
    toolsResponse: `I have access to the following tools:

1. browse_website - Navigate to a website and capture screenshots
2. terminal_open_terminal - Open a sandboxed terminal session for downloads or parsing
3. 1p_asset_annotate_asset - Highlight or box regions within session assets to support findings
4. click_element - Click on a page element
5. google_drive_list - List files in Google Drive
6. google_drive_read_file - Read content from Google Drive files
7. conversation_complete - Mark conversation as complete

These tools allow me to verify official sources, annotate evidence, and manage communications.`
  },

  gemini: {
    version: 'Gemini CLI 1.0.0',
    mcpList: `Server Name        | Status | Tools Count
aglit-source-verifier-agent | Running | 6
aglit-executive-assistant | Running | 3`,
    startResponse: 'Starting Gemini CLI with MCP server restrictions...',
    toolsResponse: `I can access these tools:

• browse_website: Web navigation and screenshots
• terminal_open_terminal: Open a sandboxed terminal session for downloads or parsing
• 1p_asset_annotate_asset: Highlight or box evidence in images
• click_element: Automated clicking
• google_drive_list: Google Drive file listing
• google_drive_read_file: Google Drive file reading
• conversation_complete: Conversation management

These tools enable source verification, evidence capture, and follow-up communications.`
  },

  openai: {
    version: 'OpenAI CLI 1.2.0',
    response: `{
  "id": "resp_abc123",
  "object": "response",
  "created": 1705123456,
  "model": "gpt-4o-mini",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "I have access to the following tools through the MCP server:\\n\\n1. **browse_website** - Navigate to websites and capture screenshots\\n2. **search_network_logs** - Search through network request logs\\n3. **get_page_elements** - Extract elements from web pages\\n4. **click_element** - Perform automated clicking\\n5. **google_drive_list** - List files in Google Drive\\n6. **google_drive_read_file** - Read content from Google Drive files\\n7. **conversation_complete** - Mark conversations as complete\\n\\nThese tools allow me to perform comprehensive web automation and Google Drive operations."
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 45,
    "completion_tokens": 120,
    "total_tokens": 165
  }
}`,
    toolsResponse: `I have access to the following tools through the MCP server:

1. **browse_website** - Navigate to websites and capture screenshots
2. **terminal_open_terminal** - Open a sandboxed terminal session for downloads or parsing
3. **1p_asset_annotate_asset** - Highlight or box key regions within images
4. **click_element** - Perform automated clicking
5. **google_drive_list** - List files in Google Drive
6. **google_drive_read_file** - Read content from Google Drive files
7. **conversation_complete** - Mark conversations as complete

These tools allow me to verify sources, annotate evidence, and manage communications.`
  },

  mcp: {
    toolsList: {
      "jsonrpc": "2.0",
      "id": 1,
      "result": {
        "tools": [
          {
            "name": "browse_website",
            "description": "Navigate to a website and capture a screenshot",
            "inputSchema": {
              "type": "object",
              "properties": {
                "url": {
                  "type": "string",
                  "description": "The URL to navigate to"
                }
              },
              "required": ["url"]
            }
          },
          {
            "name": "1p_asset_annotate_asset",
            "description": "Highlight or box regions within session assets to support findings",
            "inputSchema": {
              "type": "object",
              "properties": {
                "assetPath": {
                  "type": "string",
                  "description": "Session asset URI or normalized path"
                },
                "boundingBox": {
                  "type": "object",
                  "description": "Polygon coordinates for the annotation region",
                  "properties": {
                    "topLeft": { "type": "object" },
                    "topRight": { "type": "object" },
                    "bottomRight": { "type": "object" },
                    "bottomLeft": { "type": "object" }
                  }
                },
                "label": {
                  "type": "string",
                  "description": "Annotation label or caption"
                }
              },
              "required": ["assetPath", "boundingBox", "label"]
            }
          },
          {
            "name": "search_network_logs",
            "description": "Search through network request logs",
            "inputSchema": {
              "type": "object",
              "properties": {
                "pattern": {
                  "type": "string",
                  "description": "Search pattern for network logs"
                }
              }
            }
          },
          {
            "name": "get_page_elements",
            "description": "Get elements from the current page",
            "inputSchema": {
              "type": "object",
              "properties": {
                "selector": {
                  "type": "string",
                  "description": "CSS selector for elements"
                }
              }
            }
          },
          {
            "name": "click_element",
            "description": "Click on a page element",
            "inputSchema": {
              "type": "object",
              "properties": {
                "selector": {
                  "type": "string",
                  "description": "CSS selector for the element to click"
                }
              },
              "required": ["selector"]
            }
          },
          {
            "name": "google_drive_list",
            "description": "List files in Google Drive",
            "inputSchema": {
              "type": "object",
              "properties": {
                "query": {
                  "type": "string",
                  "description": "Search query for files"
                }
              }
            }
          },
          {
            "name": "google_drive_read_file",
            "description": "Read content from a Google Drive file",
            "inputSchema": {
              "type": "object",
              "properties": {
                "fileId": {
                  "type": "string",
                  "description": "Google Drive file ID"
                }
              },
              "required": ["fileId"]
            }
          },
          {
            "name": "conversation_complete",
            "description": "Mark conversation as complete and return results",
            "inputSchema": {
              "type": "object",
              "properties": {
                "result": {
                  "type": "string",
                  "description": "Final result or summary"
                }
              },
              "required": ["result"]
            }
          }
        ]
      }
    }
  }
};

export const EXPECTED_TOOL_NAMES = [
  'browse_website',
  'terminal_open_terminal',
  '1p_asset_annotate_asset',
  'click_element',
  'google_drive_list',
  'google_drive_read_file',
  'conversation_complete'
];

export const EXPECTED_TOOL_COUNTS = {
  'source-verifier-agent': 6,
  'executive-assistant': 5,
  'agent-builder': 2,
  'software-engineer-agent': 24
};
