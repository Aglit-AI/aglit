import type { AgentAsset, AgentConfig } from '@aglit-ai/types';

const ASSET_TYPE_LABELS: Record<AgentAsset['type'], string> = {
  file: 'File',
  url: 'URL',
};

const formatAssetLine = (asset: AgentAsset): string => {
  const kind = ASSET_TYPE_LABELS[asset.type] || 'Resource';
  const description =
    asset.description && asset.description.trim().length > 0
      ? ` — ${asset.description.trim()}`
      : '';

  return `- ${asset.label} (${kind}: ${asset.uri})${description}`;
};

export function formatAgentAssetsForPrompt(assets?: AgentAsset[]): string | null {
  if (!Array.isArray(assets) || assets.length === 0) {
    return null;
  }

  const lines = assets
    .filter(asset => Boolean(asset) && typeof asset === 'object')
    .map(asset => formatAssetLine(asset as AgentAsset));

  if (lines.length === 0) {
    return null;
  }

  return ['Supporting assets you can reference:', ...lines].join('\n');
}

export function buildSystemPromptWithAssets(agent: AgentConfig): string | undefined {
  const basePrompt = agent.systemPrompt?.trim();
  const assetsSection = formatAgentAssetsForPrompt(agent.assets);

  if (assetsSection) {
    if (basePrompt && basePrompt.length > 0) {
      return `${basePrompt}\n\n${assetsSection}`;
    }
    return assetsSection;
  }

  return basePrompt;
}
