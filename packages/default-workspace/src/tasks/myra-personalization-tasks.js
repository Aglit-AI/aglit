import { MYRA_PERSONALIZATION_AGENT_ID } from '../agents/myra-personalization.js';
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
export const MYRA_PERSONALIZATION_REFRESH_TASK_ID = 'myra-personalization-refresh-on-demand';
export const MYRA_DAILY_GLINT_TASK_ID = 'myra-daily-glint-scheduled';
export const MYRA_PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY = MYRA_PERSONALIZATION_REFRESH_TASK_ID;
export const MYRA_DAILY_GLINT_SYSTEM_TASK_KEY = MYRA_DAILY_GLINT_TASK_ID;
export const MYRA_PERSONALIZATION_REFRESH_CATEGORY = 'personalization-refresh';
export const MYRA_DAILY_GLINT_CATEGORY = 'personalization-daily-glint';
export const MYRA_PERSONALIZATION_REFRESH_TASK_NAME = 'Refresh Glint';
export const MYRA_PERSONALIZATION_REFRESH_TASK_DESCRIPTION = 'Generate wow-worthy personalized art backgrounds and music.';
export const MYRA_DAILY_GLINT_TASK_NAME = 'Daily Glint';
export const MYRA_DAILY_GLINT_TASK_DESCRIPTION = 'Run Myra once a day in Autopilot mode to refresh personalized backgrounds and music.';
export const MYRA_PERSONALIZATION_REFRESH_TASK_MESSAGE = `Refresh Glint run contract (strict):

- Follow Myra's system prompt as the primary source of behavior and safety rules.
- Source materials must be real user photos from the local Photos library (use p1_photos get_random_photos; only fall back to recents if random sampling fails).
- For each image background, default to custom_web_chatgpt action="send_message": attach the selected user photo and generate a brand-new image from that source photo (fallback to custom_web_gemini action="send_message" only when ChatGPT is unavailable).
- Before each still-image generation/edit pass, call custom_myra_random_art_style and use the returned style value in the prompt.
- Do not use Photoshop, GIMP, or any other manual editor-style tool flow for these backgrounds; use ChatGPT/Gemini image generation from the attached source photo instead.
- For each transformed still, explicitly pick one named Myra style (for example anime or Van Gogh impressionist) and include that style name in the prompt.
- Save/use only the transformed result file from that style pass (never a default/placeholder/random fallback image).
- Do not generate random/text-only backgrounds.
- The video background must be derived from one of the photo-based generated stills (not from a random prompt-only generation).
- Complete one full run in this session: save exactly 5 backgrounds total (4 images + 1 video) and exactly 2 songs.
- Save outputs immediately with p1_system actions: update_home_background and update_home_music.
- Every photo-derived background save must include items[].originalPhotoFilePath with the exact source photo path.
- Final response must include concise proof counts and short publish follow-up suggestions.
- Do not auto-publish unless explicitly requested by the user.
`;
const buildChatSequence = (params) => ({
    tool: {
        id: params.nodeId,
        type: 'call-tool',
        label: params.label,
        description: params.description,
        config: {
            toolId: 'p1_chat',
            arguments: {
                action: 'send_message',
                agent_id: MYRA_PERSONALIZATION_AGENT_ID,
                message: MYRA_PERSONALIZATION_REFRESH_TASK_MESSAGE,
                create_session_id: '{{workflow.runId}}',
                await_response: false,
            },
            metadata: {
                [TASK_EXECUTION_METADATA_KEY]: {
                    openWindowedChat: params.openWindowedChat,
                    autoApproveTools: params.autoApproveTools,
                },
                personalizationRefresh: {
                    agentId: MYRA_PERSONALIZATION_AGENT_ID,
                    mode: 'chat',
                },
            },
        },
    },
});
export const MYRA_PERSONALIZATION_REFRESH_TASK_TEMPLATE = {
    id: MYRA_PERSONALIZATION_REFRESH_TASK_ID,
    runMode: 'on_demand',
    task: {
        name: MYRA_PERSONALIZATION_REFRESH_TASK_NAME,
        description: MYRA_PERSONALIZATION_REFRESH_TASK_DESCRIPTION,
        source: 'default-workspace',
        categories: [MYRA_PERSONALIZATION_REFRESH_CATEGORY, MYRA_PERSONALIZATION_REFRESH_TASK_ID],
        isSystemTask: true,
        systemTaskKey: MYRA_PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY,
        status: 'active',
        trigger: [],
        sequence: buildChatSequence({
            nodeId: 'refresh-glint',
            label: MYRA_PERSONALIZATION_REFRESH_TASK_NAME,
            description: MYRA_PERSONALIZATION_REFRESH_TASK_DESCRIPTION,
            openWindowedChat: true,
            autoApproveTools: false,
        }),
    },
};
export const MYRA_DAILY_GLINT_TASK_TEMPLATE = {
    id: MYRA_DAILY_GLINT_TASK_ID,
    runMode: 'scheduled',
    task: {
        name: MYRA_DAILY_GLINT_TASK_NAME,
        description: MYRA_DAILY_GLINT_TASK_DESCRIPTION,
        source: 'default-workspace',
        categories: [MYRA_DAILY_GLINT_CATEGORY, MYRA_DAILY_GLINT_TASK_ID],
        isSystemTask: true,
        systemTaskKey: MYRA_DAILY_GLINT_SYSTEM_TASK_KEY,
        status: 'active',
        trigger: [
            {
                type: 'time',
                frequency: 'daily',
                startDate: '2026-01-01',
                timeOfDay: '06:00',
                timezone: 'UTC',
            },
        ],
        sequence: buildChatSequence({
            nodeId: 'daily-glint',
            label: MYRA_DAILY_GLINT_TASK_NAME,
            description: MYRA_DAILY_GLINT_TASK_DESCRIPTION,
            openWindowedChat: false,
            autoApproveTools: true,
        }),
    },
};
export const DEFAULT_WORKSPACE_TASKS = [
    MYRA_PERSONALIZATION_REFRESH_TASK_TEMPLATE,
    MYRA_DAILY_GLINT_TASK_TEMPLATE,
];
//# sourceMappingURL=myra-personalization-tasks.js.map