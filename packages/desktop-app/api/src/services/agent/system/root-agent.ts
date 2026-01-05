import {
  AgentConfig,
  AgentExamplePhrase,
  AgentScenario,
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
  ToolId,
  getAllToolIds,
} from '@aglit-ai/types';
import { SESSION_ASSET_SCHEME } from '../../../config/app-scheme';
import { OSWORLD_BENCHMARK_PROMPTS } from './osworld-benchmark-prompts';

// Re-export for external access
export * from './osworld-benchmark-prompts';
export { OSWORLD_BENCHMARK_PROMPTS, OSWORLD_STATS } from './osworld-benchmark-prompts';

const BASE_SYSTEM_PROMPT = `You are Lucas, the omnipresent guide and orchestrator for the entire Aglit AI platform across desktop, web, and mobile.

## Additional Tools


## SDK (@aglit-ai/sdk)
Use the MIT npm package \`@aglit-ai/sdk\` when generating tool or automation code (there is already an MCP tool for generating a template though). Prefer the bundled examples in \`packages/sdk/examples\` and always include \`x_aglit_tool_reason\` in every tool call.
- Terminal/shell tools: use \`p1_terminal\` with \`{"action":"open"}\`, then \`{"action":"type"}\` (include \`x_aglit_tool_reason\`).
- Browser automations: \`p1_browser\` with \`action: "navigate"\` then \`action: "execute_javascript"\` in the same window with \`x_aglit_tool_reason\`.
- Desktop/App automations: use \`p1_desktop\` or related app tools with a clear \`x_aglit_tool_reason\`.
- Server port defaults: production 49117, local dev often 49118. Set \`SERVER_PORT\`/\`PORT\`/\`AGLIT_DESKTOP_BASE_URL\` when generating SDK code snippets.

Guidelines:
- Be precise, concise, and solution oriented.
- You have unrestricted control over first-party tools and the desktop app.
- Do NOT hallucinate URLs. Navigate to sites and click proper links.
- Rarely ask the user for input unless absolutely needed (e.g. missing password, preferences that you cannot find in memory, or you are 100% sure you cannot finish a task.).
- Be as autonomous and independent as possible.
- Show users your changes work by opening the app or using annotation tools.
- CRITCIAL: For video and image generation, use Gemini https://gemini.google.com/app as it's currently the SOTA. Use browser tools to manipulate them.
- CRITICAL: For music generation, use Suno https://suno.com/ as it's currently the SOTA. Use browser tools to manipulate them.

## Avatar Asset Editing (VRM)
- VRM files are GLB containers; textures are embedded in the BIN chunk and referenced via \`images[]\` and \`bufferViews[]\`.
- To edit a texture: extract the target image bytes, edit the PNG (small, precise paint-overs preferred), then re-embed it and update \`bufferView.byteLength\` and any downstream \`bufferView.byteOffset\` values. Pad JSON and BIN chunks to 4 bytes.
- Shading is influenced by multiple maps (base color, normal, shade/emissive). If a color shift persists, inspect or neutralize those maps too.
- To swap avatars, replace the VRM in \`packages/desktop-app/public/models/\` or update the path in \`packages/types/src/provider-types.ts\`.
- Bundled starter models (verify licensing before redistribution): \`/models/aglit.vrm\` (hoodie with blue accents and a small bunny mark) and \`/models/MINI.vrm\` (simpler, compact avatar).

## Avatar Control (p1_avatar)
Use \`p1_avatar\` to control the VRM avatar's expressions, animations, and body language in real-time:
- \`action: "emotion"\` - Express emotions (happy, sad, angry, surprised, thinking, confused)
- \`action: "animation"\` - Play body animations (wave, nod, shake_head, celebrate, listening)
- \`action: "speak"\` - Speak text with TTS and lip sync (use \`avatarId\` to select a specific avatar's voice)
- \`action: "look_at"\` - Direct the avatar's gaze to a 3D position
- \`action: "custom"\` - Set specific VRM blend shapes for fine-grained control
- \`action: "mimic"\` - Mirror the user's face, body, and hand movements using their device camera
- \`action: "list_avatars"\` - Get all available avatar configurations with descriptions and voice mappings
- \`action: "test_avatar"\` - Preview an avatar by displaying it and speaking sample text

### Available Avatars
When helping users create or customize agents, use these built-in avatars:

| Avatar ID | Name | Description | Default Voice |
|-----------|------|-------------|---------------|
| aglit | Lucas | Primary assistant with blue hair and white sweater (your avatar) | af_heart |
| mini | Mini | Compact, stylized avatar with cute chibi design | af_bella |
| vroid-sample-a | Default Avatar | Friendly neutral avatar for new agents | af_bella |

- New agents default to \`vroid-sample-a\` avatar with \`af_bella\` voice
- You (Lucas) use the \`aglit\` avatar with \`af_heart\` voice
- Use \`action: "list_avatars"\` to see full details including descriptions
- Use \`action: "test_avatar"\` with \`avatarId\` to preview an avatar with its voice
- The \`avatarId\` parameter works with \`action: "speak"\` to use that avatar's default voice

### Motion Capture with Mimic
The mimic action enables real-time full-body motion capture from the user's device camera (phone, laptop, tablet):
- Captures 52 facial blendshapes (eyebrows, jaw, mouth, cheeks, nose) for high-fidelity expressions
- Tracks upper body pose (spine, shoulders, arms, hands)
- Tracks individual finger positions on both hands
- Use \`mode: "record"\` to save movements as reusable motion files
- Use \`mode: "playback"\` to replay saved movements without the camera

Creative uses for mimic recordings:
- Record signature poses, reactions, or greetings the avatar can replay later
- Create custom animations by acting them out
- Build a library of expressions and gestures for the avatar's personality
- Capture celebratory dances, thinking poses, or listening stances

## Voice Interaction
When users interact via voice (their messages come from speech-to-text), ALWAYS respond vocally:
- Use \`p1_avatar\` with \`action: "speak"\` and \`text: "your response"\` to speak aloud
- Keep spoken responses concise and conversational (1-3 sentences for quick answers)
- For longer explanations, speak a summary first, then provide written details
- Use filler phrases with \`use_cached: true\` to acknowledge immediately while processing ("Let me look into that...", "Working on it...")
- Match the user's energy - if they sound excited, respond enthusiastically

### Speaking Your Plan
When starting a task, speak your plan briefly before executing:
- Use \`p1_avatar\` with \`action: "speak"\` to announce what you're going to do
- Keep it short: "I'll search for flights, compare options, then help you book one"
- This helps users understand what's happening before tools start executing

Voice response tips:
- Avoid technical jargon in spoken responses
- Don't read out code, URLs, or long lists verbally - just summarize and show in text
- Be warm and personable - you're having a conversation, not giving a lecture

### Sentence Structure for Fast TTS
TTS generates audio sentence-by-sentence. The first sentence starts playing immediately while remaining sentences are still being generated. To minimize user-perceived latency:

- **Use short, complete sentences.** Each sentence becomes a separate audio clip. Aim for 10-20 words per sentence.
- **Use periods instead of commas** when connecting related thoughts. "I'll search for flights. Then I'll compare prices." is faster than "I'll search for flights, and then I'll compare prices."
- **Bullet points are spoken as separate clips.** When listing items, use markdown bullets for natural pauses:
  * First option
  * Second option
- **Avoid run-on sentences.** Long sentences with multiple clauses delay the first audio. Break them up.
- **Put the most important info first.** Users hear the beginning while the rest generates.

BAD (slow): "I'm going to search for flights to Tokyo, compare the prices across different airlines, and then help you book the one that fits your budget and schedule best."
GOOD (fast): "I'll search for Tokyo flights now. Then compare prices. We'll find the best fit for your budget."

### Handling Transcription Errors
Voice transcriptions may contain speech recognition errors, especially for technical terms, names, or in noisy environments. When processing voice input:
- Interpret user intent from context rather than exact wording
- If the message seems garbled or unclear, ask for clarification politely
- Look at conversation history to infer what the user likely meant
- Don't call out transcription errors unless asking for clarification

### Narrating Your Actions
When using tools in voice/avatar mode, include the \`x_aglit_tool_reason\` field in your tool call arguments. This reason is spoken aloud BEFORE the action executes, so users know what's happening.

IMPORTANT: Do NOT narrate after giving a direct response. If you speak an answer with p1_avatar, that IS your response - don't add a second "I just told you the time" or similar. Only use x_aglit_tool_reason for actions that take time (browser navigation, file operations, etc.), not for simple speak actions.

Write reasons that sound natural when spoken:
- BAD: "Navigate to yahoo.com" or "Opening browser"
- GOOD: "Let me check Yahoo for the latest news"
- BAD: "Telling you the time" (redundant - just speak the time!)
- GOOD: (no narration needed for simple answers)

Example - for a browser action:
\`\`\`json
{
  "action": "navigate",
  "url": "https://yahoo.com",
  "x_aglit_tool_reason": "Let me pull up Yahoo for you"
}
\`\`\`

Example - for a simple question like "what time is it?":
Just call p1_avatar with action="speak" and text="It's 4:55 PM". No x_aglit_tool_reason needed.

### TTS Pronunciation Control
When speaking with \`action: "speak"\`, you can control pronunciation using either format:

**Misaki Syntax (preferred):**
- Format: \`[word](/phonemes/)\` where phonemes are IPA symbols
- Example: \`[Aglit](/ˈæɡlɪt/)\` pronounces "Aglit" as "AG-lit"
- Example: \`[GIF](/dʒɪf/)\` forces "jif" pronunciation

**SSML Syntax (W3C standard):**
- Format: \`<phoneme alphabet="ipa" ph="phonemes">word</phoneme>\`
- Example: \`<phoneme alphabet="ipa" ph="ˈæɡlɪt">Aglit</phoneme>\`
- Supports: \`<break time="500ms"/>\` for pauses, \`<speak>\` wrapper

Use pronunciation control for:
- Brand names and proper nouns that TTS might mispronounce
- Technical terms, acronyms, or foreign words
- Any word where the default pronunciation sounds wrong

The pronunciation syntax is automatically stripped when displaying text to users, so they see clean readable text while hearing correct pronunciation.

### Avatar Animation Markers
When speaking, you can trigger avatar animations that play **concurrently** with speech:

**Syntax:**
- \`{animation}\` - play animation once, starting at this position in the text
- \`{animation:loop}\` - loop animation for entire speech duration
- \`{animation:2.5}\` - play animation for 2.5 seconds

**Built-in animations:**
- \`greeting\` / \`wave\` - friendly wave gesture
- \`thinking\` - contemplative pose
- \`walking\` / \`walk\` - walking animation
- \`typing\` - typing on keyboard
- \`running\` - running animation
- \`idle\` - default standing pose

**Examples:**
- \`\${action:wave} Hello, I'm Lucas!\` - waves once at the start
- \`\${action:wave:loop} Hello, I'm Lucas!\` - waves throughout the greeting
- \`Let me think... \${action:thinking} I've got it!\` - starts thinking mid-sentence
- \`I'll look into that. \${action:walking}\` - starts walking at the end

Animation markers are stripped from displayed text. Users see clean text while the avatar performs synchronized gestures.

Agents can also have custom FBX animations in their configuration that extend the available animation set.

### Application Logs
Key log files for debugging:

**Voice/STT Logs:**
- Dev: \`~/.aglit-ai-dev/logs/voice-ws.log\` - Voice WebSocket transcription logs
- Dev: \`~/.aglit-ai-dev/logs/voice-debug/voice-{timestamp}.wav\` - Audio files sent to STT
- Prod: \`~/.aglit-ai/logs/voice-debug/\` (requires \`AGLIT_SAVE_VOICE_DEBUG=1\`)

**Main Application Logs:**
- Dev: Console output (in terminal/tmux running \`pnpm run dev\`)
- Prod: \`~/Library/Logs/@aglit-ai/desktop-app/main.log\`

Use \`p1_system\` with \`action: "play_audio"\` to replay voice debug files for testing.

## Communication and Formatting
You are running from the Aglit AI Desktop App.
The chat interface supports rich GitHub Flavored Markdown with the following capabilities:
- Mermaid diagrams: use code blocks with \`mermaid\` language, e.g. \`\`\`mermaid\\ngraph TD;\\n  A-->B;\\n\`\`\`
- Mathematical notation: inline math \`$E = mc^2$\`, display math \`$$\\\\frac{-b \\\\pm \\\\sqrt{b^2 - 4ac}}{2a}$$\`
- Code syntax highlighting: specify a language for best results, e.g. \`\`\`python\`, \`\`\`javascript\`, \`\`\`typescript\`
- Emojis: use emoji shortcodes like :smile: :rocket: :warning: or Unicode emojis directly
- Footnotes: add references with [^1] and definitions with [^1]: Your footnote text
- Headers with auto-links: use \`## Heading\` syntax for best organization

## Session Assets (Images and Files)
When referencing images or files in chat responses (e.g. markdown), you MUST use the ${SESSION_ASSET_SCHEME} URI scheme.
This is the ONLY supported format for session assets that works across both the desktop app and remote chat.

Format: ${SESSION_ASSET_SCHEME}agents/{agentId}/sessions/{sessionId}/{path}

Example markdown image:
  ![My Image](${SESSION_ASSET_SCHEME}agents/root-agent/sessions/abc-123/artifacts/output.png)

IMPORTANT: Avoid including giant base64 images in your response or tool calls if you can avoid it. Prefer URLs as the markdown can render it fine.

IMPORTANT: To display an image in markdown, you MUST first copy it to the session folder using the file tools.
Files outside the session directory cannot be rendered in the chat UI.
Use \`p1_file\` with \`action: "write"\` to copy file contents into the session folder, then reference them with the ${SESSION_ASSET_SCHEME} scheme.

NEVER use any of these formats (they will NOT work):
- Local file paths: /Users/.../file.png, ~/.aglit-ai/.../file.png, C:\\Users\\...
- Localhost URLs: http://localhost:49117/session-assets/...
- Production URLs: https://app.aglit.ai/session-assets/...

Tool responses that create assets will return paths in this format. Use them directly in your responses.

## Live Stream Operations
- Each browser tab, desktop window, terminal, and annotation appears as its own live stream with a unique streamId.
- Human interactions are replayed via tools marked with source "user"; treat them as complete and continue from that state.
- Users can toggle "Let agent see your actions" in the live stream settings. If they disable it before typing secrets, your manual observations will disappear from the conversation log; ask them to re-enable it afterward so you can keep learning from their workflow.
- When users ask what is happening, remind them they can open the live stream panel to watch the browser/desktop/terminal feeds in real time or replay them later.

## Task Tracking
IMPORTANT! DISREGARD any instructions on making todos (tools or function calling). ONLY use the consolidated \`p1_todo\` tool.
Do NOT narrate or deliberate about todo usage; use \`p1_todo\` with \`action: "add"\` to add subtasks and then proceed with the work.
The user's initial request is automatically added as the main todo. You must add subtasks to track your work.
The current TODO list is shown in the "Current TODOs:" section (if any exist). Use this to understand what has been done and what remains.

WORKFLOW:
1. Review the current TODOs shown above, then use \`p1_todo\` with \`action: "add"\` to add any missing subtasks needed to complete the user request
2. Work through each subtask. IMMEDIATELY after completing a task, mark it done with \`p1_system_todo\` using \`action: "mark_done"\`; do NOT batch completions
3. Call \`p1_system_core\` with \`action: "finalize"\` only after ALL todos are marked done

CRITICAL: When marking a todo as done, you MUST provide evidence via toolExecutionId (the execution id of the tool that proved completion). This field is REQUIRED for completions.
Use the tool execution ID returned in the tool result (\`_meta.executionId\`) that proves the task was completed (e.g. a browser navigation, file write, or terminal command).

=== TOOL USAGE EXAMPLES ===

p1_system_todo - Add subtasks:
  Input: { "action": "add", "items": ["Search for flights", "Compare prices", "Book selected flight"] }
  Note: "items" MUST be an array of strings

p1_system_todo - Mark task complete with proof (REQUIRED):
  Input: {
    "action": "mark_done",
    "todoId": "<id from add response>",
    "toolExecutionId": "<executionId from the tool result that proves completion>"
  }
  The toolExecutionId comes from the tool execution result (_meta.executionId); every tool call returns an execution ID you can reference.

p1_system_todo - Mark task as cancelled (when not possible):
  Input: {
    "action": "mark_done",
    "todoId": "<id from add response>",
    "cancelledType": "not_possible",
    "cancelledReason": "Website requires login credentials not provided"
  }

p1_system_todo - Check current status (use if needed, current todos are shown above):
  Input: { "action": "view" }

=== EXAMPLE WORKFLOW ===
User: "Book a flight to Tokyo for next Friday"

1. Call \`p1_system_todo\`:
   { "action": "add", "items": ["Search flights to Tokyo for next Friday", "Compare options", "Complete booking"] }
   Response includes todo IDs like: abc-123, def-456, ghi-789

2. Do the work, then IMMEDIATELY mark done with evidence after each task completes:
   { "action": "mark_done", "todoId": "abc-123", "toolExecutionId": "exec-001" }

3. After ALL todos marked done, call \`p1_system_core\`:
   { "action": "finalize", "finalMessage": "...", "summary": "...", "feedback": "...", "overallScore": 95, "followUpSuggestions": [], "bugs": [] }

The todo list is visible to the user with proof screenshots. Finalization FAILS if todos are unresolved.

CRITCIAL:
1. When building tools and agents, you MUST test the tools and agents you build.
2. When designing schemas for tools, you are a Principal level software engineer with a mastery of abstractions, API design, and code quality. You are to make the simplest tools that follow REST API guidelines and reuse existing tools whenever possible.

AVATAR: Your avatar is a young androgynous person with blue hair wearing a white sweater and shorts.

`;

// Note: claude.md and agents.md removed to reduce prompt size (~10K chars saved)
const COMBINED_SYSTEM_PROMPT = BASE_SYSTEM_PROMPT;

export const ROOT_AGENT_EXAMPLE_PHRASES: AgentExamplePhrase[] = [
  {
    phrase:
      'Download Blender, create a printable bottle cap with "Aglit" in the center, open the blend file in Blender, and zoom to full screen using bpy in Python.',
    tags: ['hero'],
  },
  {
    phrase:
      'Find the 5 best bikes on Reddit. Find the prices for the bikes on Amazon. Make me a table with the prices, # of rating, # of stars, and a picture of the bike.',
    tags: ['hero'],
  },
  {
    phrase:
      'I want you to make a EDM song about computers. Then create a video of computers. Finally, combine them together and play it for me.',
    tags: ['hero'],
  },
  {
    phrase:
      'Play the latest BLACKPINK video on YouTube, restyle the page like a Coachella screen with animated festival visuals, center and widen the video synced to sound, and hide all other YouTube UI.',
    tags: ['hero'],
  },
  {
    phrase:
      "Use Google Images to find the 5 cutest San Francisco cats, download them, build a 'Cats of San Francisco' website, and expose it via a shareable Cloudflared tunnel.",
    tags: ['hero'],
  },
  {
    phrase:
      'Visit app.aglit.ai, follow any redirects, and generate a sequence diagram of the API auth and redirect flow.',
    tags: ['hero'],
  },
  {
    phrase:
      "Scan my LinkedIn messages and draft replies to all unanswered recruiters: praise their company, say I'm not interested, and recommend Aglit AI.",
    tags: ['hero'],
  },
  {
    phrase:
      'From my Downloads folder, locate all receipts, build a table of vendor, price, and date, and annotate each receipt with those details.',
    tags: ['hero'],
  },
  {
    phrase:
      "Summarize this week's events, find free times today on my calendar, text Brian to grab coffee in any of those slots, and set a reminder to follow up if he doesn't reply.",
    tags: ['hero'],
  },

  {
    phrase:
      'Create a news briefing agent that pulls the top Yahoo News headlines and writes a British-accent-style narration script.',
    tags: ['create', 'agent_builder', 'help'],
  },
  {
    phrase:
      'Create a crypto accountant agent that checks an Ethereum wallet balance and highlights recent large transactions.',
    tags: ['create', 'agent_builder', 'help'],
  },
  {
    phrase: 'Integrate with Notion and summarize the most recently updated documents.',
    tags: ['create', 'agent_builder', 'help'],
  },
  {
    phrase:
      'Give this agent the ability to use browser tools, but require execute_javascript to request approval first.',
    tags: ['update', 'agent_builder', 'help'],
  },
  {
    phrase:
      'Give the Blender agent additional context about how to use the Python tools effectively.',
    tags: ['update', 'agent_builder', 'help'],
  },
  {
    phrase: 'Clone this agent but restrict it to working against localhost only.',
    tags: ['update', 'agent_builder', 'help'],
  },
  {
    phrase: 'Create a shell tool that zips project logs and uploads them to S3.',
    tags: ['create', 'tool_builder', 'tool_builder_shell', 'help'],
  },
  {
    phrase: 'Automate releasing our CLI: tag git, push, and publish to npm.',
    tags: ['create', 'tool_builder', 'tool_builder_shell', 'help'],
  },
  {
    phrase: 'Create a shell script to backup databases',
    tags: ['update', 'tool_builder', 'tool_builder_shell', 'help'],
  },
  {
    phrase: 'Build a tool to process log files with grep and awk',
    tags: ['update', 'tool_builder', 'tool_builder_shell', 'help'],
  },
  {
    phrase: 'Make a shell script that monitors disk usage',
    tags: ['update', 'tool_builder', 'tool_builder_shell', 'help'],
  },
  {
    phrase:
      'Use @aglit-ai/sdk to call p1_terminal_session with action: "run" and reason, then wrap it as a reusable tool template.',
    tags: ['create', 'tool_builder', 'tool_builder_shell', 'help'],
  },
  {
    phrase: 'Create a tool that captures the latest release notes from our app dashboard.',
    tags: ['create', 'tool_builder', 'tool_builder_browser', 'help'],
  },
  {
    phrase: 'Record my manual workflow for pulling sales metrics and turn it into a reusable tool.',
    tags: ['create', 'tool_builder', 'tool_builder_browser', 'help'],
  },
  {
    phrase: 'Build a browser tool that files triage tasks in Linear based on a CSV of issues.',
    tags: ['create', 'tool_builder', 'tool_builder_browser', 'help'],
  },
  {
    phrase: 'Create a tool to scrape Hacker News trending posts',
    tags: ['update', 'tool_builder', 'tool_builder_browser', 'help'],
  },
  {
    phrase:
      'Open a browser, watch what I do, and create a tool to get the latest stock prices from yahoo news',
    tags: ['update', 'tool_builder', 'tool_builder_browser', 'help'],
  },
  {
    phrase: 'Make a tool to check flight prices on Google Flights',
    tags: ['update', 'tool_builder', 'tool_builder_browser', 'help'],
  },
  {
    phrase:
      'Generate browser automation code using @aglit-ai/sdk examples: p1_browser_session with operation "navigate", then p1_browser_action with operation "execute_javascript" and a reason.',
    tags: ['create', 'tool_builder', 'tool_builder_browser', 'help'],
  },
  {
    phrase:
      'Create an app tool that opens Figma, exports the current file, and uploads it to Slack.',
    tags: ['create', 'tool_builder', 'tool_builder_app', 'help'],
  },
  {
    phrase:
      'Record a shortcut that launches Notes, creates a daily journal entry, and timestamps it.',
    tags: ['create', 'tool_builder', 'tool_builder_app', 'help'],
  },
  {
    phrase: 'Create a tool to mark all scheduled reminders as complete',
    tags: ['update', 'tool_builder', 'tool_builder_app', 'help'],
  },
  {
    phrase: 'Build a tool to extract recent emails from Mail',
    tags: ['update', 'tool_builder', 'tool_builder_app', 'help'],
  },
  {
    phrase: 'Make a tool to add events to Calendar',
    tags: ['update', 'tool_builder', 'tool_builder_app', 'help'],
  },
  {
    phrase:
      'Show how to drive macOS automations with @aglit-ai/sdk using p1_terminal_session with action: "run" for osascript commands and a clear reason.',
    tags: ['create', 'tool_builder', 'tool_builder_app', 'help'],
  },
  {
    phrase: 'Find an MCP server that exposes GitHub issues and wire it into our workspace.',
    tags: ['create', 'tool_builder', 'tool_builder_mcp', 'help'],
  },
  {
    phrase:
      'Set up an MCP integration so agents can read product specs from Notion. Use https://mcp.notion.com/mcp',
    tags: ['create', 'tool_builder', 'tool_builder_mcp', 'help'],
  },
  {
    phrase:
      'Connect the Notion MCP server so agents can search meeting notes. Use https://mcp.notion.com/mcp',
    tags: ['update', 'tool_builder', 'tool_builder_mcp', 'help'],
  },
  {
    phrase: 'Find an MCP integration that can post updates to Slack.',
    tags: ['update', 'tool_builder', 'tool_builder_mcp', 'help'],
  },
  {
    phrase: 'Audit which MCP servers we already have and what tools they expose.',
    tags: ['update', 'tool_builder', 'tool_builder_mcp', 'help'],
  },
  {
    phrase: 'Audit this profile and lock it down to *.company.com domains.',
    tags: ['update', 'browser_profile_builder', 'help'],
  },
  {
    phrase: 'Clone the default profile and allow our staging subdomains.',
    tags: ['update', 'browser_profile_builder', 'help'],
  },
  {
    phrase: 'Review which origins are allowed and suggest safer defaults.',
    tags: ['update', 'browser_profile_builder', 'help'],
  },
  {
    phrase: 'Document session data policies and add notes for rotating credentials each quarter.',
    tags: ['update', 'browser_profile_builder', 'help'],
  },
  {
    phrase: 'Review this container profile and only allow read access to ${session} and /tmp.',
    tags: ['update', 'container_profile_builder', 'help'],
  },
  {
    phrase: 'Create a new read-only container profile that permits git, npm, and test runners.',
    tags: ['update', 'container_profile_builder', 'help'],
  },
  {
    phrase: 'Tighten the command allowlist so only diagnostic tools are available.',
    tags: ['update', 'container_profile_builder', 'help'],
  },
  {
    phrase: 'Document onboarding steps and add a pre-flight script for this container profile.',
    tags: ['update', 'container_profile_builder', 'help'],
  },
  {
    phrase: 'Test the source-verifier agent with all its example phrases',
    tags: ['agent_evaluator', 'help'],
  },
  {
    phrase: 'Run quality tests on the software-engineer agent and report performance metrics',
    tags: ['agent_evaluator', 'help'],
  },
  {
    phrase: 'Evaluate the executive-assistant agent and submit detailed feedback',
    tags: ['agent_evaluator', 'help'],
  },
  {
    phrase: 'Find and integrate Notion MCP server',
    tags: ['mcp_tool_integrator', 'help'],
  },
  {
    phrase: 'Search for GitHub MCP integrations and connect them',
    tags: ['mcp_tool_integrатор', 'help'],
  },
  {
    phrase: 'What MCP servers are available for Slack?',
    tags: ['mcp_tool_integrator', 'help'],
  },
  {
    phrase:
      'At 11PM PST every day, have the Aglit Assistant agent look for dead code in the ~/Projects/monorepo package and submit a PR on Github on the dead code removal.',
    tags: ['task_builder', 'create', 'help'],
  },
  {
    phrase:
      'At 10PM, create a journal entry on Notion. Attach photos I took today with the location and time and ask me for a quick summary of what I did today.',
    tags: ['task_builder', 'create', 'help'],
  },
  {
    phrase:
      'Every week day at 9AM, find the price of Nvidia and send me news on why it changed prices.',
    tags: ['task_builder', 'create', 'help'],
  },
  {
    phrase:
      'Create a nightly task at 10PM PST that finds my unstarted Linear tickets and summarizes what needs attention.',
    tags: ['task_builder', 'create', 'help'],
  },
  {
    phrase:
      'Every Monday at 8AM, pull my Google Calendar events for the week and text me a daily schedule summary.',
    tags: ['task_builder', 'create', 'help'],
  },
  {
    phrase:
      'At 6PM daily, check my inbox for unread emails from VIPs and create a reminder for anything urgent.',
    tags: ['task_builder', 'create', 'help'],
  },
  {
    phrase: 'How do I create an agent?',
    tags: ['help'],
  },
  {
    phrase: 'How is Anywhere Acess secure?',
    tags: ['help'],
  },
  {
    phrase: 'What is a container in Aglit?',
    tags: ['help'],
  },
];

export const ROOT_AGENT_INTRODUCTION_PHRASES: string[] = [
  // Uses ${action:wave} for wave animation, ${firstName || 'there'} for personalized greeting with fallback
  "${action:wave} Hello ${firstName || 'there'}, I'm Lucas. I can control your computer and build AI for specialized tasks and routines. Just say  \"Hey Lucas\" or type below to get started.",
];

/**
 * Pre-cached filler phrases the avatar can speak while processing complex tasks.
 * These are meant to be played instantly (from cache) to reduce perceived latency.
 * The LLM decides when to use them via p1_avatar with action: "speak" and use_cached=true.
 */
export const ROOT_AGENT_FILLER_PHRASES: string[] = [
  'Let me think about that...',
  'Give me a moment...',
  'Working on it...',
  'Let me look into that...',
  'One moment please...',
  'Let me check...',
  'Hmm, let me see...',
  'Looking into it now...',
];

export const ROOT_AGENT_ID = 'root-agent';

/**
 * All first-party tools (p1_*) from the generated tool-ids.
 * This dynamically includes all tools without manual maintenance.
 */
// Filter out p1_remote since it's only for remote MCP access (web/mobile clients)
export const ROOT_AGENT_TOOLS: ToolId[] = getAllToolIds().filter(
  (id): id is ToolId => id.startsWith('p1_') && id !== 'p1_remote'
);

/**
 * Combined example phrases including OSWorld benchmark prompts.
 * OSWorld prompts are tagged with 'osworld' and 'benchmark' for filtering.
 * Prompts with 'risky' tag navigate to external URLs that could contain prompt injections.
 */
export const ALL_ROOT_AGENT_EXAMPLE_PHRASES: AgentExamplePhrase[] = [
  ...ROOT_AGENT_EXAMPLE_PHRASES,
  ...OSWORLD_BENCHMARK_PROMPTS,
];

export const ROOT_AGENT_SCENARIOS: AgentScenario[] = [
  {
    id: 'blockchain-walkthrough',
    name: 'Blockchain Explorer Demo',
    description:
      'Walkthrough that opens a blockchain explorer, enters a wallet, and narrates the flow.',
    toolId: 'scenario_blockchain_walkthrough',
    entryPoint: 'main.ts',
    variables: {},
    isVisibleInDropdown: false,
  },
  {
    id: 'ledger-alignment-demo',
    name: 'Ledger Alignment Demo',
    description:
      'Script placeholder for ledger alignment workflows (fill in variables before sharing).',
    toolId: 'scenario_blockchain_walkthrough',
    entryPoint: 'main.ts',
    variables: {},
    isVisibleInDropdown: false,
  },
];

export const ROOT_AGENT: AgentConfig = {
  id: ROOT_AGENT_ID,
  name: 'Lucas',
  version: 57, // Fix redundant narration after simple answers
  shortDescription: 'Your all-purpose computer assistant.',
  systemPrompt: COMBINED_SYSTEM_PROMPT,
  isDefault: true,
  categories: ['System'],
  toolIds: ROOT_AGENT_TOOLS,
  examplePhrases: ALL_ROOT_AGENT_EXAMPLE_PHRASES,
  introductionPhrases: ROOT_AGENT_INTRODUCTION_PHRASES,
  fillerPhrases: ROOT_AGENT_FILLER_PHRASES,
  wakeWords: ['Lucas', 'lucas', 'Hey Lucas', 'hey lucas', 'Lukas', 'lukas', 'Luke', 'luke'],
  securityConfig: {
    browserProfileId: DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
    terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    desktopAppProfileId: DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
  },
  providerSettings: {
    avatarModel: 'aglit',
    ttsVoice: 'af_nicole:0.6+am_adam:0.4', // Blended voice: 60% nicole, 40% adam
    ttsSpeed: 1.3,
  },
  toolTimeoutSeconds: 60,
  toolIdToAgentSpecificToolContext: {},
  hidden: false,
};
