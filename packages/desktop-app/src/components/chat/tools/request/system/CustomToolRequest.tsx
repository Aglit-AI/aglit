import { memo } from 'react';

import { Box, Info, Play, Search } from 'lucide-react';

import { ToolRequestProps } from '../../shared';

/** Request preview for p1_custom - shows the action and target tool */
export const CustomToolRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string | undefined;
  const toolName = args.x_aglit_tool_name as string | undefined;
  const toolAction = args.action_name as string | undefined;
  const payload = args.payload as Record<string, unknown> | undefined;
  const limit = args.limit as number | undefined;
  const offset = args.offset as number | undefined;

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
        return toolName ? `Run ${toolName}` : 'Invoke Tool';
      case 'get_schema':
        return toolName ? `Schema: ${toolName}` : 'Get Schema';
      default:
        return action || 'Custom Tool';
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

      {action === 'invoke' && toolAction && (
        <div className="text-[10px] text-slate-400">
          Action: <span className="text-slate-300 font-mono">{toolAction}</span>
        </div>
      )}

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
