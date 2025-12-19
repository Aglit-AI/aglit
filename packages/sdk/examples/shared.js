// Shared example utilities for aglit-ai-sdk
const { executeTool, createChat } = require('..');

const baseUrl =
  process.env.AGLIT_DESKTOP_BASE_URL ??
  `http://127.0.0.1:${process.env.SERVER_PORT ?? process.env.PORT ?? '49117'}`;

const agentId = process.env.AGLIT_AGENT_ID ?? 'root-agent';

function makeSessionId(name) {
  return `sdk-example-${name}-${Date.now().toString(36)}`;
}

function unwrapResult(toolResponse) {
  return toolResponse?.data?.result || null;
}

module.exports = {
  executeTool,
  createChat,
  baseUrl,
  agentId,
  makeSessionId,
  unwrapResult,
};
