import { memo } from 'react';

import { Box, Info, Play, Search } from 'lucide-react';

import { ToolRequestProps } from '../../shared';

/** Format custom tool name: custom_web_cnn -> CNN, custom_google_news -> Google News */
const formatCustomToolName = (toolName: string): string => {
  // Remove 'custom_' prefix
  const withoutPrefix = toolName.replace(/^custom_/, '');
  const rawWords = withoutPrefix.split('_').filter(Boolean);
  // Drop transport prefixes so UI shows "Datadog" instead of "WEB Datadog"
  const words = rawWords.filter(
    (word, index) =>
      !(index === 0 && (word.toLowerCase() === 'web' || word.toLowerCase() === 'app'))
  );
  const normalizedWords = words.length > 0 ? words : rawWords;
  // Split by underscore and format each word
  return normalizedWords
    .map(word => {
      // Short words (≤3 chars) are likely acronyms - uppercase them
      if (word.length <= 3) {
        return word.toUpperCase();
      }
      // Otherwise title case
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
};

/** Infer action from payload - query means Search, etc. */
const inferActionFromPayload = (payload: Record<string, unknown> | undefined): string | null => {
  if (!payload) return null;
  const keys = Object.keys(payload).filter(k => !k.startsWith('x_aglit_'));
  // If there's a query param, it's a search
  if (keys.includes('query')) return 'Search';
  // If there's an action param, use it
  if (typeof payload.action === 'string') {
    const action = payload.action;
    return action.charAt(0).toUpperCase() + action.slice(1).replace(/_/g, ' ');
  }
  return null;
};

/** Request preview for p1_custom - shows the action and target tool */
export const CustomToolRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string | undefined;
  const toolName = args.x_aglit_tool_name as string | undefined;
  const payload = args.payload as Record<string, unknown> | undefined;
  const limit = args.limit as number | undefined;
  const offset = args.offset as number | undefined;

  // Format the tool name nicely (CNN instead of custom_web_cnn)
  const formattedToolName = toolName ? formatCustomToolName(toolName) : null;
  // Infer action from payload (query -> Search, etc.)
  const inferredAction = inferActionFromPayload(payload);

  const getActionIcon = () => {
    switch (action) {
      case 'describe':
        return <Search size={12} />;
      case 'invoke':
        return <Play size={12} />;
      case 'get_schema':
        return <Info size={12} />;
      default:
        return <Box size={12} />;
    }
  };

  const getActionLabel = () => {
    switch (action) {
      case 'describe':
        return 'List Custom Tools';
      case 'invoke':
        // Show "CNN: Search" format if we have both tool name and inferred action
        if (formattedToolName && inferredAction) {
          return `${formattedToolName}: ${inferredAction}`;
        }
        return formattedToolName || 'Custom Tool';
      case 'get_schema':
        return formattedToolName ? `Schema: ${formattedToolName}` : 'Get Schema';
      default:
        return formattedToolName || 'Custom Tool';
    }
  };

  const getActionColor = () => {
    switch (action) {
      case 'describe':
        return 'text-sky-300';
      case 'invoke':
        return 'text-emerald-300';
      case 'get_schema':
        return 'text-amber-300';
      default:
        return 'text-slate-300';
    }
  };

  return (
    <div className="space-y-1.5">
      <div className={`flex items-center gap-1.5 ${getActionColor()}`}>
        {getActionIcon()}
        <span className="font-medium text-xs">{getActionLabel()}</span>
      </div>

      {action === 'describe' && (limit !== undefined || offset !== undefined) && (
        <div className="text-[10px] text-slate-400">
          {offset !== undefined && offset > 0 && <span>offset: {offset}</span>}
          {limit !== undefined && <span className="ml-2">limit: {limit}</span>}
        </div>
      )}

      {action === 'invoke' && payload && Object.keys(payload).length > 0 && (
        <div className="mt-1 p-1.5 bg-slate-800/50 rounded text-[10px]">
          <div className="text-slate-500 mb-0.5">Parameters:</div>
          <div className="space-y-0.5">
            {Object.entries(payload)
              .filter(([key]) => !key.startsWith('x_aglit_'))
              .slice(0, 5)
              .map(([key, value]) => (
                <div key={key} className="flex gap-2">
                  <span className="text-slate-400 font-mono">{key}:</span>
                  <span className="text-slate-300 truncate max-w-[200px]">
                    {typeof value === 'string'
                      ? value.length > 50
                        ? `${value.slice(0, 50)}...`
                        : value
                      : JSON.stringify(value)}
                  </span>
                </div>
              ))}
            {Object.keys(payload).filter(k => !k.startsWith('x_aglit_')).length > 5 && (
              <div className="text-slate-500 italic">
                +{Object.keys(payload).filter(k => !k.startsWith('x_aglit_')).length - 5} more
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
CustomToolRequest.displayName = 'CustomToolRequest';
