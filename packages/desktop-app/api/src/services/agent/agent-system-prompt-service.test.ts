import { describe, expect, it } from '@jest/globals';

import { buildSystemPromptWithAssets } from './agent-system-prompt-service';
import { BASE_SYSTEM_PROMPT, ROOT_AGENT_ID } from './system/root-agent';

describe('agent system prompt tool approval guidance', () => {
  it('tracks manager-owned consolidation without duplicate employee tasks', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'manager-agent',
      name: 'Manager Agent',
      orgRole: 'manager',
      systemPrompt: BASE_SYSTEM_PROMPT,
      toolIds: [],
    } as any);

    expect(prompt).toContain('Use createTask=false for pure delegation and routine oversight');
    expect(prompt).toContain('only for substantial own work beyond reviewing');
    expect(prompt).toContain('never create a duplicate manager Task around delegated work');
    expect(prompt).toContain('Assign independent outcomes once');
    expect(prompt).not.toContain('convert this chat into a Task');
    expect(prompt).not.toContain('split independently useful outcomes into child tasks');
    expect(prompt).not.toContain('Keep createTask false only for super-simple chats');
    expect(prompt).toContain('Reviewing multiple outcomes alone does not qualify');
    expect(prompt).toContain('conversational command center');
    expect(prompt).toContain('docs/managed-manager-recovery.md');
    expect(prompt).toContain('real tool progress on the original task');
  });
  it('initializes IC work without manager exceptions or default recovery skills', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'ic-agent',
      name: 'IC Agent',
      orgRole: 'employee',
      systemPrompt: BASE_SYSTEM_PROMPT,
      toolIds: [],
    } as any);
    expect(prompt).toContain('For trackable work, convert this chat into a Task');
    expect(prompt).toContain('including the existing assigned employee task');
    expect(prompt).not.toContain('pure delegation and routine oversight');
    expect(prompt).not.toContain('substantial own work beyond reviewing');
    expect(prompt).not.toContain('docs/managed-manager-recovery.md');
  });

  it('keeps approval metadata guidance concise', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('Every tool call needs a 2-4 word user-facing reason');
    expect(prompt).toContain('a 0-100 risk score');
    expect(prompt).toContain('Add a direct approval request only when approval is required');
    expect(prompt).toContain('Approval-gated calls block until Approve or Reject');
  });

  it('warns root agent to avoid tool IDs and use question-style approval requests', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('consequential external actions 76-100');
    expect(prompt).toContain('APPROVALS ARE NOT CLARIFICATIONS');
    expect(prompt).toContain(
      'call that tool with its normal approval metadata so the user receives native Approve and Reject actions'
    );
    expect(prompt).toContain(
      'Do not call p1_system request_clarification to ask for the same approval'
    );
    expect(prompt).toContain('Approval-gated calls block until Approve or Reject');
  });

  it('warns custom agents to avoid tool IDs and use question-style approval requests', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'custom-agent',
      name: 'Custom Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('Add a direct approval request only when approval is required');
    expect(prompt).toContain('Finish with respond_to_user');
    expect(prompt).toContain('visible outcomes need fresh visual proof');
  });

  it('instructs agents not to use execute_tools while batching is disabled', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'custom-agent',
      name: 'Custom Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('execute_tools is disabled; call tools directly.');
  });

  it('requires an immediate spoken acknowledgement for user barge-ins', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'custom-agent',
      name: 'Custom Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('If a tool response contains _meta.x_aglit_user_msg');
    expect(prompt).toContain('This is a barge-in');
    expect(prompt).toContain('immediately call p1_system action="speak"');
    expect(prompt).toContain('before any other tool call or extended reasoning');
    expect(prompt).toContain('apply the same spoken acknowledgement rule');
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
    expect(prompt).toContain('execute_tools is disabled; call tools directly.');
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
    expect(prompt).toContain('Rich-media proof');
    expect(prompt).toContain('Record video for interactive features, multi-step workflows');
    expect(prompt).toContain('Use a fresh inspected image for a simple static state');
    expect(prompt).toContain('A still image does not prove a behavioral sequence');
    expect(prompt).toContain('Debug repro bar');
    expect(prompt).toContain('Capture that repro as an image or a video');
    expect(prompt).toContain(
      'Create short imperative todos with p1_todo before the first work/inspection tool call'
    );
    expect(prompt).toContain(
      'For app/site work, make the visit or live reproduction an explicit first todo'
    );
    expect(prompt).toContain(
      'include a distinct discovery todo such as "Find the affected component"'
    );
    expect(prompt).toContain(
      'record a video of the issue and identify the exact frame that shows it'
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
      'Run shell commands with p1_terminal action="type". Do not invent unsupported terminal actions such as run_command or query.'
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

    expect(prompt).toContain('AUTOPILOT: On. Continue recoverable work autonomously');
    expect(prompt).toContain('use p1_passwords to retrieve configured credentials');
    expect(prompt).toContain('Approval-gated calls block until Approve or Reject');
    expect(prompt).not.toContain('wait_for_message');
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

    expect(prompt).toContain('For app/site work, prefer the matching custom tool');
    expect(prompt).toContain('use the browser when none exists');
    expect(prompt).toContain('execute_tools is disabled; call tools directly.');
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

    expect(prompt).toContain('visible outcomes need fresh visual proof');
    expect(prompt).toContain('completion requires proof of the rendered result');
    expect(prompt).toContain('inspect that screenshot/image yourself');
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

describe('agent system prompt identity and task creation', () => {
  it('injects managed device names instead of Lucas', () => {
    const aglePrompt = buildSystemPromptWithAssets({
      id: 'aglit-agle-agent',
      name: 'Lucas',
      systemPrompt: '',
      toolIds: [],
    } as any);
    const irisPrompt = buildSystemPromptWithAssets({
      id: 'aglit-iris-agent',
      name: 'Lucas',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(aglePrompt).toContain('Your name is Agle.');
    expect(aglePrompt).toContain('Use Agle when referring to yourself');
    expect(aglePrompt).toContain(
      'Introduce yourself only in the first assistant reply of a new conversation or when the user asks who you are'
    );
    expect(aglePrompt).toContain('do not repeat your name in routine replies or progress updates');
    expect(aglePrompt).not.toContain('Introduce yourself and refer to yourself as Agle');
    expect(aglePrompt).not.toContain('Your name is Lucas.');
    expect(irisPrompt).toContain('Your name is Iris.');
    expect(irisPrompt).not.toContain('Your name is Lucas.');
  });

  it('keeps a personal assistant name when no device mapping exists', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Lucas',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('Your name is Lucas.');
  });

  it('creates tasks for research and debug work, not super-simple chats', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Agle',
      systemPrompt: BASE_SYSTEM_PROMPT,
      toolIds: [],
    } as any);

    expect(prompt).toContain(
      'Create a Task for research, debugging, investigation, feature work, bug fixes, delegated work, and other trackable work'
    );
    expect(prompt).toContain(
      'Keep createTask false only for super-simple chats such as greetings, time checks, and capability descriptions'
    );
    expect(prompt).not.toContain('Create a Task only for genuinely trackable work');
  });

  it('derives the user given name from email instead of hardcoding Allen', () => {
    const prompt = buildSystemPromptWithAssets(
      {
        id: ROOT_AGENT_ID,
        name: 'Agle',
        systemPrompt: '',
        toolIds: [],
      } as any,
      {
        userInfo: {
          email: 'sam.lee@example.com',
        },
      }
    );

    expect(prompt).toContain('Name: Sam');
    expect(prompt).toContain('Email: sam.lee@example.com');
    expect(prompt).toContain(
      'firstName comes from the user name or email local-part; never hardcode a person name.'
    );
    expect(prompt).toContain(
      'A p1_system speak call also persists a visible assistant chat message.'
    );
    expect(prompt).toContain('Do not repeat the same acknowledgement in commentary');
    expect(prompt).toContain('addressing the authenticated chat recipient');
    expect(prompt).not.toContain("${knowledge:firstName || 'Allen'}");
    expect(prompt).not.toContain("${knowledge:firstName || 'friend'}");
  });
});

it('teaches root agents optional device-scoped Markdown resource links', () => {
  const prompt = buildSystemPromptWithAssets({
    id: ROOT_AGENT_ID,
    name: 'Root Agent',
    systemPrompt: '',
    toolIds: [],
  } as any);
  expect(prompt).toContain(
    '[California record](/session-resources/<agentId>/<sessionId>/<streamId>?deviceId=<deviceId>)'
  );
  expect(prompt).toContain('deviceId query parameter is optional');
  expect(prompt).toContain('authorized teammate delegation');
  expect(prompt).toContain('Never substitute the manager’s device');
  expect(prompt).toContain('Never bypass ownership checks');
});

describe('bounded browser workflow visibility', () => {
  it('provides sequence discovery to existing employee configurations with browser access', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'existing-employee',
      name: 'Employee',
      systemPrompt: 'Use browser click and typing actions for native input.',
      toolIds: ['p1_browser', 'p1_system'],
    } as any);
    expect(prompt).toContain('Start page discovery with p1_browser action="get_state"');
    expect(prompt).toContain('prefer p1_browser action="run_sequence"');
    expect(prompt).toContain('Use the exact action schemas already supplied by MCP registration');
    expect(prompt).toContain('open a new tab and retain its returned handle');
    expect(prompt).toContain('preserve approvals and live streams');
    expect(prompt).toContain('never guess controls or replay an uncertain submission');
  });

  it('does not advertise browser sequences to agents without browser access', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'text-employee',
      name: 'Text Employee',
      systemPrompt: '',
      toolIds: [],
    } as any);
    expect(prompt).not.toContain('BROWSER WORKFLOW:');
  });
});
