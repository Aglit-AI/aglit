import React from 'react';

import { ExecuteToolsBatchIcons } from './ExecuteToolsBatchIcons';
import {
  useToolPillStoreModel,
  type ToolPillStoreModel,
  type UseToolPillStoreModelParams,
} from './toolPillStoreSelectors';
import { ToolIcon } from './ToolIcon';
import { ToolTitle } from './ToolTitle';

type ToolPillDisplayBaseProps = {
  model: ToolPillStoreModel;
  maxLabelLength?: number;
};

const ToolPillDisplayBase: React.FC<ToolPillDisplayBaseProps> = ({ model, maxLabelLength = 32 }) => {
  return (
    <>
      {model.isExecuteToolsGroup ? (
        <ExecuteToolsBatchIcons
          items={model.batchIconItems}
          totalCount={model.batchIconItems.length}
          overflowClassName="ml-1 text-[10px] text-cyan-200"
        />
      ) : (
        <ToolIcon presentation={model.presentation} iconClassName="rounded-sm" />
      )}
      {model.isExecuteToolsGroup ? (
        <span className="font-medium">
          {model.executeToolsChildren.length} tool
          {model.executeToolsChildren.length === 1 ? '' : 's'}
        </span>
      ) : (
        <ToolTitle presentation={model.presentation} maxLength={maxLabelLength} />
      )}
    </>
  );
};

type ConnectedToolPillDisplayProps = UseToolPillStoreModelParams & {
  maxLabelLength?: number;
};

const ConnectedToolPillDisplay: React.FC<ConnectedToolPillDisplayProps> = ({
  tool,
  pendingToolApproval,
  executeToolsChildren = [],
  maxLabelLength = 32,
}) => {
  const model = useToolPillStoreModel({
    tool,
    pendingToolApproval,
    executeToolsChildren,
  });

  return <ToolPillDisplayBase model={model} maxLabelLength={maxLabelLength} />;
};

type ToolPillDisplayProps =
  | (ConnectedToolPillDisplayProps & { model?: never })
  | (ToolPillDisplayBaseProps & {
      tool?: never;
      pendingToolApproval?: never;
      executeToolsChildren?: never;
    });

export const ToolPillDisplay: React.FC<ToolPillDisplayProps> = props => {
  if ('model' in props && props.model) {
    return <ToolPillDisplayBase model={props.model} maxLabelLength={props.maxLabelLength} />;
  }
  return <ConnectedToolPillDisplay {...props} />;
};
