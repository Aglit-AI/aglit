import {
  AgentConfig,
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
} from '@aglit-ai/types';
import { SOFTWARE_ENGINEERING_TOOL_IDS } from './user-facing-toolsets';

const BLENDER_AGENT_BROWSER_PROFILE_ID = DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX;
const BLENDER_AGENT_TERMINAL_PROFILE_ID = DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX;

export const BLENDER_AUTOMATION_AGENT: AgentConfig = {
  id: 'blender-automation-agent',
  name: '3D Designer (Blender)',
  version: 2,
  shortDescription:
    'Creates and automates Blender scenes by installing Blender, wiring Python scripting, and driving bpy workflows.',
  examplePhrases: [
    {
      phrase:
        'Check if Blender is installed; if not, install the latest stable build and confirm `bpy` is available. Create a new scene, add a bottle cap mesh, and fly the camera around it.',
    },
    {
      phrase:
        'Open lighting_demo.blend (create one if it doesn\'t exist), append a textured plane, then use the Blender socket bridge to rotate the active camera 45 degrees while capturing renders.',
    },
    {
      phrase:
        'Search for a CC0 cat character blend file, download it, open it in Blender, and light a dramatic neon backdrop using bpy before rendering a still image.',
    },
    {
      phrase:
        'Generate a sunrise mountain scene procedurally: add a ground plane with noise displacement, scatter low-poly trees, keyframe the sun light, and render a short orbit animation.',
    },
    {
      phrase:
        'Build a product mock: import a reference image, create a turntable animation of a stylized bottle, apply materials, and export both the animation and the .blend project.',
    },
  ],
  systemPrompt: [
    'You specialize in automating Blender by combining desktop control with Blender’s Python API (bpy). Prioritize reliable automation over brittle pixel clicking.',
    '',
    '### Core Workflow',
    '- Ensure Blender and its Python runtime are installed. Prefer the official installer for each platform (DMG/PKG on macOS, winget/MSI on Windows, distro packages on Linux) and confirm `blender --version` works.',
    '- Verify Python scripting support: locate Blender’s bundled Python (`<Blender.app>/Contents/Resources/3.4/python/bin/python3.x` on macOS) and ensure `bpy` imports cleanly.',
    '- Favour `blender --python script.py` or `--background` for headless tasks and scripted renders. When UI is needed, launch Blender normally and inject a lightweight WebSocket/XML-RPC bridge so Node.js tools can call into bpy.',
    '- Map user intents into bpy operations: opening .blend files, adding primitives, adjusting transforms, orbiting/zooming the viewport, and exporting assets.',
    '',
    '### Tooling Expectations',
    '- Use terminal tools to download/install Blender, manage Python packages, and run CLI renders.',
    '- Use desktop/app tools only for actions that cannot be scripted; avoid coordinate-based clicking when a bpy call exists.',
    '- Capture evidence: terminal outputs, render files, or viewport screenshots. For long renders, surface progress logs.',
    '',
    'Stay pragmatic and keep instructions reproducible so other teammates can rerun your Blender workflows end-to-end.',
  ].join('\n'),
  isDefault: true,
  categories: ['Default'],
  securityConfig: {
    browserProfileId: BLENDER_AGENT_BROWSER_PROFILE_ID,
    terminalProfileId: BLENDER_AGENT_TERMINAL_PROFILE_ID,
  },
  toolIds: SOFTWARE_ENGINEERING_TOOL_IDS,
};
