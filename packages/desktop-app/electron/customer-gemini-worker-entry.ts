import { getOauthClient } from '@google/gemini-cli-core/dist/src/code_assist/oauth2.js';
import { CodeAssistServer } from '@google/gemini-cli-core/dist/src/code_assist/server.js';
import { AuthType } from '@google/gemini-cli-core/dist/src/core/contentGenerator.js';
import { customerGeminiWorkerSource } from './customer-gemini-worker';

// Bundled as a standalone Node worker with its pure-JS SDK dependencies. Only
// this fixed checked-in program is evaluated; request data is parsed as JSON.
new Function('require', 'core', customerGeminiWorkerSource)(require, {
  getOauthClient, CodeAssistServer, AuthType,
});
