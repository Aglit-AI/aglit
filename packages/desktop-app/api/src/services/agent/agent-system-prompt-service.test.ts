import { describe, expect, it } from '@jest/globals';

import { buildSystemPromptWithAssets } from './agent-system-prompt-service';
import { ROOT_AGENT_ID } from './system/root-agent';

describe('agent system prompt tool approval guidance', () => {
  it('recommends contextual approval images without making them blocking', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('APPROVAL IMAGES ARE STRONGLY RECOMMENDED BUT OPTIONAL');
    expect(prompt).toContain(
      'especially helpful when the user reviews an approval from a phone notification'
    );
    expect(prompt).toContain(
      'The backend ignores a missing or invalid optional image and still creates the approval request'
    );
  });

  it('warns root agent to avoid tool IDs and use question-style approval requests', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('NEVER mention tool IDs like p1_browser');
    expect(prompt).toContain('phrased as a direct permission question aligned with the action');
    expect(prompt).toContain('Can I search Google for OpenClaw feedback?');
    expect(prompt).toContain('For safe actions like p1_avatar speak and p1_system respond_to_user');
    expect(prompt).toContain(
      'If the user explicitly asked you to get approval before performing an action, score that action as high risk (76-100)'
    );
    expect(prompt).toContain(
      'Score reversible Google Docs/Sheets/Slides document creation and content edits as moderate risk (26-75), not high risk'
    );
    expect(prompt).toContain('entering known credentials into an expected login form');
    expect(prompt).toContain(
      'Inputting known credentials, verification codes, account names, or other already-provided login material'
    );
    expect(prompt).toContain('creating a new spreadsheet');
    expect(prompt).toContain('sharing a file externally');
    expect(prompt).toContain('making purchases');
    expect(prompt).toContain('APPROVALS ARE NOT CLARIFICATIONS');
    expect(prompt).toContain(
      'call that tool with its normal approval metadata so the user receives native Approve and Reject actions'
    );
    expect(prompt).toContain(
      'Do not call p1_system request_clarification to ask for the same approval'
    );
    expect(prompt).toContain('APPROVAL IMAGES ARE STRONGLY RECOMMENDED BUT OPTIONAL');
    expect(prompt).toContain(
      'populate x_aglit_ai_tool_approval_image with its /session-assets/<agentId>/<sessionId>/... URI'
    );
    expect(prompt).toContain(
      'reuse a canonical browser or desktop pre-action preview when it clearly shows the exact target and action'
    );
    expect(prompt).toContain('Never delay or skip an approval because this field is absent');
    expect(prompt).toContain(
      'The backend ignores a missing or invalid optional image and still creates the approval request'
    );
    expect(prompt).toContain(
      'especially helpful when the user reviews an approval from a phone notification'
    );
  });

  it('warns custom agents to avoid tool IDs and use question-style approval requests', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'custom-agent',
      name: 'Custom Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('NEVER mention tool IDs like p1_browser');
    expect(prompt).toContain('phrased as a direct permission question aligned with the action');
    expect(prompt).toContain('omit x_aglit_ai_approval_request');
    expect(prompt).toContain(
      'respond_to_user is a terminal completion signal for the current task, not a way to hand unfinished acceptance criteria to the root agent'
    );
    expect(prompt).toContain(
      'If any required implementation, deploy, validation, proof, notification, or cleanup remains, continue in the same task/session'
    );
  });

  it('instructs agents not to use execute_tools while batching is disabled', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'custom-agent',
      name: 'Custom Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('PARALLEL TOOL BATCHING');
    expect(prompt).toContain('p1_system action="execute_tools" is temporarily disabled');
    expect(prompt).toContain('Call each needed p1_* or custom_* tool directly');
  });

  it('does not include execute_tools child-shape examples from registered tools', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'custom-agent',
      name: 'Custom Agent',
      systemPrompt: '',
      toolIds: ['p1_file', 'mcp__photos-provider__p1_photos'],
    } as any);

    expect(prompt).not.toContain('Example child shape using tools you already have registered');
    expect(prompt).not.toContain('"action":"execute_tools","calls":[');
    expect(prompt).not.toContain('"name":"p1_file"');
    expect(prompt).not.toContain('"name":"p1_photos"');
    expect(prompt).not.toContain('"name":"mcp__photos-provider__p1_photos"');
    expect(prompt).toContain('execute_tools is disabled for now');
  });

  it('includes runtime hint guidance to validate visible fixes and attach proof', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'runtime-repair-agent',
      name: 'Runtime Repair Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('Runtime hints and warnings');
    expect(prompt).toContain('do not finalize from code changes alone');
    expect(prompt).toContain('perform one real end-to-end or browser/desktop/mobile validation');
    expect(prompt).toContain(
      'capture or read proof such as a screenshot/live frame/video/artifact'
    );
    expect(prompt).toContain(
      'include the proof-producing toolExecutionId or artifact path in respond_to_user'
    );
    expect(prompt).toContain('WINDOWS/Iris stream repair gate');
    expect(prompt).toContain('ports 49117, 49118, and 49119');
    expect(prompt).toContain('real WebRTC frame or exact host/browser evidence');
    expect(prompt).toContain('verify real click, double-click, and copy shortcut behavior');
    expect(prompt).toContain('Iris accountant workflow smoke');
  });

  it('includes p1_file guidance only when the agent has p1_file access', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'file-agent',
      name: 'File Agent',
      systemPrompt: '',
      toolIds: ['p1_file', 'p1_terminal'],
    } as any);

    expect(prompt).toContain(
      'For local/workspace files, use p1_file action="view" when you already know the file path.'
    );
    expect(prompt).toContain(
      'For filename/path discovery, use p1_file action="search_paths" with file_pattern. For content search, use p1_file action="search_content" with pattern. p1_file does not support a directory list action.'
    );
    expect(prompt).toContain(
      'If you are unsure about the exact inputs for any squashed tool action, you may call p1_system action="view_action_input_schema" with tool_name and tool_action for a narrowed schema instead of guessing.'
    );
    expect(prompt).toContain(
      'For read-only shell commands (for example rg, ls, find, git status), prefer p1_terminal action="query".'
    );
    expect(prompt).toContain(
      'For p1_terminal action="type", treat returned output as a short terminal snapshot, not proof that the command completed.'
    );
    expect(prompt).toContain('Do not rely on processStatus/idle alone for sequencing.');
    expect(prompt).toContain(
      'When writable p1_file actions are available in list_tools, treat stale "read-only environment" assumptions as outdated and proceed with implementation work.'
    );
    expect(prompt).toContain(
      'When creating new files in the session workspace, prefer p1_file action=session_write with a relative path'
    );
  });

  it('allows provider-native built-ins and skills instead of forcing Aglit MCP tools first', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'image-agent',
      name: 'Image Agent',
      systemPrompt: '',
      toolIds: ['p1_file', 'p1_system', 'p1_custom'],
    } as any);

    expect(prompt).not.toContain('Use only Aglit MCP tools first');
    expect(prompt).toContain('use provider-native built-ins or skills directly');
    expect(prompt).toContain('including image generation and image viewing');
    expect(prompt).toContain('Do not wrap provider-native built-ins or skills');
  });

  it('hints ChatGPT or provider-native image editing for initial image-to-3D reference prep', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'image-to-3d-agent',
      name: 'Image To 3D Agent',
      systemPrompt: '',
      toolIds: ['p1_custom', 'custom_web_chatgpt', 'custom_web_meshy_ai'],
    } as any);

    expect(prompt).toContain('IMAGE-TO-3D');
    expect(prompt).toContain('prefer ChatGPT/custom_web_chatgpt');
    expect(prompt).toContain('initial image edit/generation step');
    expect(prompt).toContain('then (3) run the primary 3D generation tool path');
  });

  it('hints configured credential lookup when the agent has p1_passwords access', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'login-agent',
      name: 'Login Agent',
      systemPrompt: '',
      toolIds: ['p1_passwords'],
    } as any);

    expect(prompt).toContain(
      'use p1_passwords to retrieve configured credentials instead of asking the user for the password'
    );
    expect(prompt).toContain('Enter the returned password only into the matching login page');
  });

  it('keeps autopilot login and polling flows autonomous', () => {
    const prompt = buildSystemPromptWithAssets(
      {
        id: 'autopilot-agent',
        name: 'Autopilot Agent',
        systemPrompt: '',
        toolIds: ['p1_passwords', 'p1_system'],
      } as any,
      { autoApproveTools: true }
    );

    expect(prompt).toContain('AUTOPILOT: On. Continue autonomously');
    expect(prompt).toContain('Do not use p1_system wait_for_message for configured credentials');
    expect(prompt).toContain('ordinary tool polling');
    expect(prompt).toContain('"wait N seconds" choices');
    expect(prompt).toContain('Use wait_for_message only when a real external human decision');
    expect(prompt).not.toContain(
      'AUTOPILOT: On. Use p1_system wait_for_message with action choices for passwords'
    );
  });

  it('omits p1_file guidance when the agent lacks p1_file access', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'no-file-agent',
      name: 'No File Agent',
      systemPrompt: '',
      toolIds: ['p1_browser'],
    } as any);

    expect(prompt).not.toContain(
      'For local/workspace files, use p1_file action="view" when you already know the file path.'
    );
    expect(prompt).not.toContain(
      'For filename/path discovery, use p1_file action="search_paths" with file_pattern. For content search, use p1_file action="search_content" with pattern. p1_file does not support a directory list action.'
    );
    expect(prompt).not.toContain(
      'If you are unsure about the exact inputs for any squashed tool action, you may call p1_system action="view_action_input_schema" with tool_name and tool_action for a narrowed schema instead of guessing.'
    );
    expect(prompt).not.toContain(
      'When creating new files in the session workspace, prefer p1_file action=session_write with a relative path'
    );
    expect(prompt).not.toContain('Use p1_file action="image_analyze" only as a fallback');
  });

  it('does not inject stale root-only video proof guidance', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).not.toContain('VIDEO PROOF (UI/custom-web-tool fixes)');
    expect(prompt).not.toContain('CUSTOM WEB TOOL REPAIR LOOP');
    expect(prompt).not.toContain('CREATE-CHAT DELEGATION');
    expect(prompt).not.toContain('ROOT PRIORITY OVERRIDES (HIGHEST PRIORITY)');
  });

  it('does not inject root-only video proof guidance for non-root agents', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'custom-agent',
      name: 'Custom Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).not.toContain('VIDEO PROOF (UI/custom-web-tool fixes)');
    expect(prompt).not.toContain('CREATE-CHAT DELEGATION');
    expect(prompt).not.toContain('ROOT PRIORITY OVERRIDES (HIGHEST PRIORITY)');
  });

  it('includes clip discovery and recommended-skill guidance for audio-to-song requests', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('AUDIO CLIP WORKFLOW');
    expect(prompt).toContain('Do NOT call p1_terminal or p1_file search/list just to locate clips');
    expect(prompt).toContain('tagsAny that includes has_midi, basic_pitch_ready');
    expect(prompt).toContain('prefer the primary matching tool path first');
    expect(prompt).toContain('use recommended skills to guide the exact workflow');
  });

  it('requires reading full article context and preserving lyrics for article-to-song work', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('ARTICLE-TO-CREATIVE WORKFLOW');
    expect(prompt).toContain('open and read the actual source content');
    expect(prompt).toContain('rather than relying only on a headline or search snippet');
    expect(prompt).toContain('preserve those lyrics closely');
  });

  it('tells root agent to read recommended skills early', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('RECOMMENDED SKILLS');
    expect(prompt).toContain('read them early');
    expect(prompt).toContain('instead of improvising brand-specific instructions from memory');
  });

  it('includes recommended custom read-only actions in read-only macro output', () => {
    const prompt = buildSystemPromptWithAssets(
      {
        id: ROOT_AGENT_ID,
        name: 'Root Agent',
        systemPrompt: '${knowledge:getP1ReadOnlyTools}\n${knowledge:recommendedCustomTools}',
        toolIds: [],
      } as any,
      {
        recommendedCustomTools: [
          {
            id: 'custom_web_google',
            name: 'Google',
            description: 'Google web automation',
            actions: ['search_news', 'latest_news'],
            readOnlyActions: ['search_news', 'latest_news'],
          },
        ],
      }
    );

    expect(prompt).toContain('Recommended custom read-only actions (direct custom_* tools):');
    expect(prompt).toContain('custom_web_google: search_news, latest_news');
    expect(prompt).toContain(
      'custom_web_google (actions: search_news, latest_news) (read-only actions: search_news, latest_news): Google web automation'
    );
  });

  it('injects workspace default streams and current open stream identifiers', () => {
    const prompt = buildSystemPromptWithAssets(
      {
        id: ROOT_AGENT_ID,
        name: 'Root Agent',
        systemPrompt: '${knowledge:workspaceStreams}',
        toolIds: [],
      } as any,
      {
        workspaceStreams: {
          workspaceId: 'aglit-workspace',
          workspaceName: 'Aglit',
          defaultFocusedStreamId: 'aglit-desktop',
          defaultStreams: [
            {
              id: 'aglit-desktop',
              displayName: 'Full desktop',
              type: 'desktop',
              mode: 'thumbnail-warm',
              layout: 'focused',
              description: 'Keep the last captured desktop frame warm.',
            },
            {
              id: 'aglit-web-dev-logs',
              displayName: 'Web logs',
              type: 'terminal-log',
              mode: 'lazy',
              layout: 'side',
              ptyId: 'aglit-web-dev',
              sourceProcessId: 'aglit-web-dev',
            },
          ],
          startStreams: [
            {
              id: 'aglit-web-app',
              displayName: 'Web app',
              type: 'web-app',
              mode: 'tab-warm',
              layout: 'side',
              website: 'Aglit web app',
              url: 'http://localhost:6173',
              startScriptId: 'aglit-web-dev',
              processId: 'aglit-web-dev',
              healthCheckUrl: 'http://localhost:6173',
              heartbeatIntervalMs: 30000,
            },
          ],
          openStreams: [
            {
              streamId: 'browser:123',
              windowId: '123',
              tabId: '456',
              appName: 'Chrome',
              windowName: 'Aglit',
              status: 'running',
              type: 'browser',
            },
          ],
        },
      }
    );

    expect(prompt).toContain('Workspace Streams Context:');
    expect(prompt).toContain('Workspace: Aglit');
    expect(prompt).toContain('Default focused stream: aglit-desktop');
    expect(prompt).toContain('Default streams:');
    expect(prompt).toContain(
      '- aglit-desktop (Full desktop; type=desktop; mode=thumbnail-warm; layout=focused; Keep the last captured desktop frame warm.)'
    );
    expect(prompt).toContain(
      '- aglit-web-dev-logs (Web logs; type=terminal-log; mode=lazy; layout=side; ptyId=aglit-web-dev; sourceProcessId=aglit-web-dev)'
    );
    expect(prompt).toContain('Start streams:');
    expect(prompt).toContain(
      '- aglit-web-app (Web app; type=web-app; mode=tab-warm; layout=side; website=Aglit web app; url=http://localhost:6173; startScriptId=aglit-web-dev; processId=aglit-web-dev; healthCheckUrl=http://localhost:6173; heartbeatIntervalMs=30000)'
    );
    expect(prompt).toContain('Currently open user streams:');
    expect(prompt).toContain(
      '- streamId=browser:123 (type=browser; windowId=123; tabId=456; app=Chrome; window=Aglit; status=running)'
    );
    expect(prompt).not.toContain('${knowledge:workspaceStreams}');
  });

  it('injects delegation agent hints from short descriptions when the macro is present', () => {
    const prompt = buildSystemPromptWithAssets(
      {
        id: ROOT_AGENT_ID,
        name: 'Root Agent',
        systemPrompt: '${knowledge:delegationAgents}',
        toolIds: [],
      } as any,
      {
        delegationAgents: [
          {
            id: 'myra-personalization',
            shortDescription: 'Your personal artist and foodie',
          },
          {
            id: 'code-repair',
            shortDescription: 'Tooling and repository repair specialist',
          },
        ],
      }
    );

    expect(prompt).toContain(
      'Use `myra-personalization` whenever you need your "Your personal artist and foodie".'
    );
    expect(prompt).toContain(
      'Use `code-repair` whenever you need your "Tooling and repository repair specialist".'
    );
  });

  it('removes delegation macro tokens when no delegation agents are provided', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '${knowledge:delegationAgents}',
      toolIds: [],
    } as any);

    expect(prompt).not.toContain('${knowledge:delegationAgents}');
  });

  it('instructs agents to prefer custom web tools first and fallback to browser control', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('CUSTOM TOOL ROUTING');
    expect(prompt).toContain('prefer matching direct custom_* tools first');
    expect(prompt).toContain('continue with p1_browser web control');
    expect(prompt).toContain('execute_tools is disabled for now');
    expect(prompt).not.toContain('execute_tools children must use canonical ids in calls[].name');
    expect(prompt).not.toContain('NEVER pass provider-prefixed aliases (mcp__...) in calls[].name');
  });

  it('instructs tool-result inspection via p1_system view_tool_result instead of p1_file view on tool-use json', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('TOOL RESULT INSPECTION');
    expect(prompt).toContain('p1_system action="view_tool_result"');
    expect(prompt).toContain('Do NOT open session tool-use JSON files via p1_file action="view"');
  });

  it('requires rendered artifact proof and screenshot inspection before completion', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('ARTIFACT COMPLETION PROOF');
    expect(prompt).toContain('HTML apps, 3D models, visual docs');
    expect(prompt).toContain('completion requires proof of the rendered result');
    expect(prompt).toContain('capture or obtain a screenshot/preview image');
    expect(prompt).toContain('inspect that screenshot/image yourself');
    expect(prompt).toContain('satisfies the user request');
    expect(prompt).toContain('look intentional, polished, and useful');
    expect(prompt).toContain(
      'verify the main visible surfaces, navigation, hero/content areas, buttons, contrast'
    );
    expect(prompt).toContain('do not ship a superficial hue/filter overlay or tiny badge');
    expect(prompt).toContain(
      'If the screenshot shows a mediocre, partial, obscured, or low-quality result, iterate'
    );
    expect(prompt).toContain(
      'For HTML/site/app and 3D model deliverables, attach both the generated file and the inspected screenshot/preview'
    );
    expect(prompt).toContain('report the blocker instead of claiming the artifact is complete');
  });

  it('prefers finished visual surfaces over terminal snapshots for visible todo proof', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('Match proof to the todo outcome');
    expect(prompt).toContain('fresh screenshot, live frame, rendered preview');
    expect(prompt).toContain('Do not use a random terminal snapshot as primary proof');
    expect(prompt).toContain('open the exact proof asset with the available image viewer');
    expect(prompt).toContain('inspect its pixels yourself');
    expect(prompt).toContain('notification and Tasks-page thumbnail');
    expect(prompt).toContain('prominent, unobscured, and readable when reduced');
    expect(prompt).toContain('tiny nested screens');
    expect(prompt).toContain('Use proof.boundingBox to crop to the relevant result');
  });

  it('automatically appends recommended skills when the base prompt omits the macro', () => {
    const prompt = buildSystemPromptWithAssets(
      {
        id: 'myra-personalization',
        name: 'Myra',
        systemPrompt: 'Read linked provider skills early before website-backed work.',
        toolIds: [],
      } as any,
      {
        recommendedSkills: [
          {
            title: 'Gemini',
            description: 'Use Gemini for image, video, and audio generation when relevant.',
          },
          {
            title: 'Suno',
            description: 'Use Suno for music generation and download the final audio file.',
          },
        ],
      }
    );

    expect(prompt).toContain('Read linked provider skills early before website-backed work.');
    expect(prompt).toContain('Skills (follow these workflows when relevant):');
    expect(prompt).toContain('- Gemini');
    expect(prompt).toContain('Use Gemini for image, video, and audio generation when relevant.');
    expect(prompt).toContain('- Suno');
    expect(prompt).toContain('Use Suno for music generation and download the final audio file.');
  });

  it('does not duplicate recommended skills when the base prompt already uses the macro', () => {
    const prompt = buildSystemPromptWithAssets(
      {
        id: 'macro-agent',
        name: 'Macro Agent',
        systemPrompt: 'Start here.\n${knowledge:recommendedSkills}',
        toolIds: [],
      } as any,
      {
        recommendedSkills: [
          {
            title: 'Grok',
            description: 'Use Grok for image and video generation.',
          },
        ],
      }
    );

    expect(prompt).toContain('Start here.');
    expect(prompt).toContain('Skills (follow these workflows when relevant):');
    expect(prompt).toContain('- Grok');
    expect(prompt?.match(/Skills \(follow these workflows when relevant\):/g)).toHaveLength(1);
  });

  it('adds native dialog input recovery guidance only for the root agent', () => {
    const rootPrompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);
    const customPrompt = buildSystemPromptWithAssets({
      id: 'custom-agent',
      name: 'Custom Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(rootPrompt).toContain('BROWSER/APP INPUT RECOVERY');
    expect(rootPrompt).toContain('inspect a fresh full-desktop view');
    expect(rootPrompt).toContain('permission, clipboard, file-picker, security, approval');
    expect(rootPrompt).toContain("retry with the target's native browser/app controls first");
    expect(customPrompt).not.toContain('BROWSER/APP INPUT RECOVERY');
  });
});
