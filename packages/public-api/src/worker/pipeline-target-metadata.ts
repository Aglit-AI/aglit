import type { components } from '@aglit-ai/types/generated/public-api-types';

type Metadata = components['schemas']['PipelineTargetMetadata'];
const link = (stageId: string, label: string, url: string, text = url): Metadata => ({ stageId, label, text, url });

/** Authenticated display configuration, independent of command execution and success. */
export function pipelineTargetMetadata(packageName: string, targetId: string, sourceCommit?: string): Metadata[] {
  const name = packageName.replace(/^@aglit-ai\//, ''), metadata: Metadata[] = [];
  if (/^[a-z0-9-]+$/.test(name)) {
    const revision = sourceCommit && /^[a-f0-9]{40}$/.test(sourceCommit) ? sourceCommit : 'master';
    metadata.push(link('source', 'Repository', `https://github.com/Aglit-AI/monorepo/tree/${revision}/packages/${name}`, 'Aglit-AI/monorepo · packages/' + name));
  }
  if (name === 'public-api') metadata.push(
    link('default', 'Public API', 'https://console.aglit.ai'),
    link('default', 'Pipelines', 'https://pipelines.aglit.ai'),
  );
  if (name === 'web-app') metadata.push(link('default', 'Website', 'https://aglit.ai'), link('default', 'Web app', 'https://app.aglit.ai'));
  if (name === 'model-proxy-service') metadata.push(link('default', 'Model endpoint', 'https://models.aglit.ai'));
  if (name === 'desktop-app' || name === 'host-app') metadata.push(
    link('canary', 'Release repository', `https://github.com/Aglit-AI/${name}-release-canary`),
    link('default', 'Release repository', `https://github.com/Aglit-AI/${name}-release`),
  );
  if (name === 'mobile-app' && targetId === 'mobile-ios') metadata.push(
    link('testflight', 'TestFlight', 'https://appstoreconnect.apple.com/apps/6754395814/testflight'),
    link('production', 'App Store', 'https://apps.apple.com/app/id6754395814'),
    { stageId: 'production', label: 'Publication', text: 'Publishes after store approval' },
  );
  if (name === 'mobile-app' && targetId === 'mobile-android') metadata.push(
    link('internal', 'Play Console', 'https://play.google.com/console'),
    link('production', 'Google Play', 'https://play.google.com/store/apps/details?id=ai.aglit.mobile'),
    { stageId: 'production', label: 'Publication', text: 'Publishes after store approval' },
  );
  return metadata;
}
