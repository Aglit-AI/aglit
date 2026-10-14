import { getOauthClient, CodeAssistServer, AuthType } from '@google/gemini-cli-core';
import { customerGeminiWorkerSource } from './customer-gemini-worker';

// Gemini core is a pinned build dependency bundled into this guest-only Node
// worker, not an installed host runtime or a second agent harness. Only this
// fixed checked-in program is evaluated; request data is parsed as JSON.
new Function('require', 'core', customerGeminiWorkerSource)(require, {
  getOauthClient, CodeAssistServer, AuthType,
});
