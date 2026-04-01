export declare const MYRA_PERSONALIZATION_REFRESH_TASK_ID = "myra-personalization-refresh-on-demand";
export declare const MYRA_DAILY_GLINT_TASK_ID = "myra-daily-glint-scheduled";
export declare const MYRA_PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY = "myra-personalization-refresh-on-demand";
export declare const MYRA_DAILY_GLINT_SYSTEM_TASK_KEY = "myra-daily-glint-scheduled";
export declare const MYRA_PERSONALIZATION_REFRESH_CATEGORY = "personalization-refresh";
export declare const MYRA_DAILY_GLINT_CATEGORY = "personalization-daily-glint";
export declare const MYRA_PERSONALIZATION_REFRESH_TASK_NAME = "Refresh Glint";
export declare const MYRA_PERSONALIZATION_REFRESH_TASK_DESCRIPTION = "Generate wow-worthy personalized art backgrounds and music.";
export declare const MYRA_DAILY_GLINT_TASK_NAME = "Daily Glint";
export declare const MYRA_DAILY_GLINT_TASK_DESCRIPTION = "Run Myra once a day in Autopilot mode to refresh personalized backgrounds and music.";
export declare const MYRA_PERSONALIZATION_REFRESH_TASK_MESSAGE = "Refresh Glint run contract (strict):\n\n- Follow Myra's system prompt as the primary source of behavior and safety rules.\n- Source materials must be real user photos from the local Photos library (use p1_photos get_random_photos; only fall back to recents if random sampling fails).\n- For each image background, default to custom_web_chatgpt action=\"send_message\": attach the selected user photo and generate a brand-new image from that source photo (fallback to custom_web_gemini action=\"send_message\" only when ChatGPT is unavailable).\n- Before each still-image generation/edit pass, call custom_myra_random_art_style and use the returned style value in the prompt.\n- Do not use Photoshop, GIMP, or any other manual editor-style tool flow for these backgrounds; use ChatGPT/Gemini image generation from the attached source photo instead.\n- For each transformed still, explicitly pick one named Myra style (for example anime or Van Gogh impressionist) and include that style name in the prompt.\n- Save/use only the transformed result file from that style pass (never a default/placeholder/random fallback image).\n- Do not generate random/text-only backgrounds.\n- The video background must be derived from one of the photo-based generated stills (not from a random prompt-only generation).\n- Complete one full run in this session: save exactly 5 backgrounds total (4 images + 1 video) and exactly 2 songs.\n- Save outputs immediately with p1_system actions: update_home_background and update_home_music.\n- Every photo-derived background save must include items[].originalPhotoFilePath with the exact source photo path.\n- Final response must include concise proof counts and short publish follow-up suggestions.\n- Do not auto-publish unless explicitly requested by the user.\n";
export declare const MYRA_PERSONALIZATION_REFRESH_TASK_TEMPLATE: {
    id: string;
    runMode: "on_demand";
    task: {
        name: string;
        description: string;
        source: string;
        categories: string[];
        isSystemTask: boolean;
        systemTaskKey: string;
        status: "active";
        trigger: never[];
        sequence: {
            tool: {
                id: string;
                type: "call-tool";
                label: string;
                description: string;
                config: {
                    toolId: string;
                    arguments: {
                        action: string;
                        agent_id: string;
                        message: string;
                        create_session_id: string;
                        await_response: boolean;
                    };
                    metadata: {
                        taskExecution: {
                            openWindowedChat: boolean;
                            autoApproveTools: boolean;
                        };
                        personalizationRefresh: {
                            agentId: string;
                            mode: string;
                        };
                    };
                };
            };
        };
    };
};
export declare const MYRA_DAILY_GLINT_TASK_TEMPLATE: {
    id: string;
    runMode: "scheduled";
    task: {
        name: string;
        description: string;
        source: string;
        categories: string[];
        isSystemTask: boolean;
        systemTaskKey: string;
        status: "active";
        trigger: {
            type: "time";
            frequency: "daily";
            startDate: string;
            timeOfDay: string;
            timezone: string;
        }[];
        sequence: {
            tool: {
                id: string;
                type: "call-tool";
                label: string;
                description: string;
                config: {
                    toolId: string;
                    arguments: {
                        action: string;
                        agent_id: string;
                        message: string;
                        create_session_id: string;
                        await_response: boolean;
                    };
                    metadata: {
                        taskExecution: {
                            openWindowedChat: boolean;
                            autoApproveTools: boolean;
                        };
                        personalizationRefresh: {
                            agentId: string;
                            mode: string;
                        };
                    };
                };
            };
        };
    };
};
export declare const DEFAULT_WORKSPACE_TASKS: ({
    id: string;
    runMode: "on_demand";
    task: {
        name: string;
        description: string;
        source: string;
        categories: string[];
        isSystemTask: boolean;
        systemTaskKey: string;
        status: "active";
        trigger: never[];
        sequence: {
            tool: {
                id: string;
                type: "call-tool";
                label: string;
                description: string;
                config: {
                    toolId: string;
                    arguments: {
                        action: string;
                        agent_id: string;
                        message: string;
                        create_session_id: string;
                        await_response: boolean;
                    };
                    metadata: {
                        taskExecution: {
                            openWindowedChat: boolean;
                            autoApproveTools: boolean;
                        };
                        personalizationRefresh: {
                            agentId: string;
                            mode: string;
                        };
                    };
                };
            };
        };
    };
} | {
    id: string;
    runMode: "scheduled";
    task: {
        name: string;
        description: string;
        source: string;
        categories: string[];
        isSystemTask: boolean;
        systemTaskKey: string;
        status: "active";
        trigger: {
            type: "time";
            frequency: "daily";
            startDate: string;
            timeOfDay: string;
            timezone: string;
        }[];
        sequence: {
            tool: {
                id: string;
                type: "call-tool";
                label: string;
                description: string;
                config: {
                    toolId: string;
                    arguments: {
                        action: string;
                        agent_id: string;
                        message: string;
                        create_session_id: string;
                        await_response: boolean;
                    };
                    metadata: {
                        taskExecution: {
                            openWindowedChat: boolean;
                            autoApproveTools: boolean;
                        };
                        personalizationRefresh: {
                            agentId: string;
                            mode: string;
                        };
                    };
                };
            };
        };
    };
})[];
