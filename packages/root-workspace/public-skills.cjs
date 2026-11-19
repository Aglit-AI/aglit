"use strict";
const fs = require('node:fs');
const path = require('node:path');
const body = file => fs.readFileSync(path.join(__dirname, 'skills', file), 'utf8')
  .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();
const definitions = [
  { directory: 'agentic-dev-swarm', id: 'agentic_dev_swarm', name: 'Agentic Dev Swarm Setup', description: 'Set up private-network development, verify hot reload and publish task-linked visual E2E proof in a rolling dev-swarm PR.', tags: ['development', 'HMR', 'Tailscale', 'GitHub', 'proof'], references: [
    ['assets/pull-request-template.md', 'proof-template', 'Write a concise task-linked proof comment'],
    ['references/private-network-hmr.md', 'private-network-hmr', 'Set up private-network hot reload'],
    ['references/safe-replay.md', 'safe-replay', 'Reconcile shared dev-swarm history safely'],
    ['references/pipeline-conventions.md', 'pipeline-conventions', 'Configure and register a pipeline'],
  ] },
  { directory: 'aglit-connect-devices', id: 'aglit_connect_devices', name: 'Connect devices with Aglit', description: 'Set up and repair original computers, desktop/browser permissions and device control through existing authenticated adapters.', tags: ['device', 'enrollment', 'connection', 'simulator', 'desktop', 'browser', 'permissions'], references: [
    ['references/setup-readiness.md', 'setup-readiness', 'Check and repair desktop and browser readiness'],
    ['references/connection-guide.md', 'connection-guide', 'Connect an original computer'],
    ['references/cli-management.md', 'cli-management', 'Manage existing employee access and work'],
    ['references/device-integration.md', 'device-integration', 'Integrate phones, simulators and peripherals'],
  ] },
  { directory: 'aglit-storybook-avatar', id: 'storybook_avatar', name: 'Customize a live storybook avatar', description: 'Create transparent GIF avatars and customize authenticated voice-mode GIF/image/VRM scenes.', tags: ['avatar', 'GIF', 'VRM', 'voice', 'storybook'], references: [
    ['references/gif-mouth-authoring.md', 'gif-mouth-authoring', 'Author avatar frames and speech-reactive mouths'],
  ] },
  { directory: 'aglit-avatar-emotions', id: 'avatar_emotions', name: 'Avatar emotions', description: 'List and use existing emotions and animations when avatar mode is enabled.', tags: ['avatar', 'emotion'], references: [] },
];
exports.ROOT_PUBLIC_SKILLS = definitions.map(definition => {
  let content = body(definition.directory + '/SKILL.md');
  for (const [file, id] of definition.references) {
    content = content.split('](' + file + ')').join('] (load this skill action "' + id + '")');
  }
  content = content.replace(/\[Connect devices\]\(\.\.\/aglit-connect-devices\/SKILL\.md\)/g,
    'Connect devices (root-workspace-aglit_connect_devices)');
  return { id: definition.id, name: definition.name, description: definition.description,
    kind: 'general', tags: definition.tags, content,
    actions: definition.references.map(([file, id, name]) => ({ id, name,
      description: name, tags: definition.tags, content: body(definition.directory + '/' + file) })) };
});
