// Tool definition interface for type safety and maintainability
export interface ToolDefinition {
  name: string;
  description: string;
  example: string;
}

// Concise tool definitions following nanobrowser's approach
export const TOOL_DEFINITIONS: Record<string, ToolDefinition> = {
  navigate: {
    name: 'navigate',
    description: 'Navigate to a URL',
    example: '{"url": "https://example.com"}',
  },
  get_visible_elements: {
    name: 'get_visible_elements',
    description: 'Return a compact list of currently actionable DOM nodes (text, tag/role, href, bounding box, index)',
    example: '{}',
  },
  click: {
    name: 'click',
    description: 'Click one of the indexed visible elements',
    example: '{"index": 5}',
  },
  type: {
    name: 'type',
    description: 'Focus an input/textarea element and type',
    example: '{"index": 3, "text": "hello world"}',
  },
  scroll: {
    name: 'scroll',
    description: 'Scroll viewport or target element to reveal more elements',
    example: '{"direction": "down"} or {"amount": 500}',
  },
  evaluate: {
    name: 'evaluate',
    description: 'Execute JavaScript code in the browser context for data manipulation',
    example: '{"code": "document.title"} or {"code": "document.querySelector(\'.data\').textContent"}',
  }
} as const;

// Tool name constants for backward compatibility
export const TOOL_NAMES = {
  NAVIGATE: 'navigate',
  GET_VISIBLE_ELEMENTS: 'get_visible_elements',
  CLICK: 'click',
  TYPE: 'type',
  SCROLL: 'scroll',
  EVALUATE: 'evaluate',
} as const;
