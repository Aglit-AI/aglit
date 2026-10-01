import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEMO_AGENT_IDS = new Set(['aglit-milly-agent', 'aglit-brian-agent', 'aglit-iris-agent']);
const REQUEST_URL = 'https://console.aglit.ai/api/demo-requests';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function getAuthenticatedEmail({ userDataPath, agentId, sessionId }) {
  if (!DEMO_AGENT_IDS.has(agentId)) throw new Error('This inquiry tool is only available to Support & Demo Squad.');
  if (!userDataPath || !/^[a-zA-Z0-9_-]+$/.test(sessionId ?? '')) throw new Error('An authenticated demo chat session is required.');
  const configPath = path.join(userDataPath, 'agents', agentId, 'sessions', sessionId, 'session-config.json');
  const sessionConfig = JSON.parse(readFileSync(configPath, 'utf8'));
  const email = sessionConfig.remoteAuth?.userEmail?.trim().toLowerCase();
  if (!email || !EMAIL_PATTERN.test(email)) throw new Error('The signed-in customer email is unavailable for this chat.');
  return email;
}

export async function submitInquiry({ requestSummary, email, fetchImpl = fetch }) {
  const summary = requestSummary?.trim();
  if (!summary || summary.length > 4000) throw new Error('request_summary must contain 1 to 4000 characters.');
  if (!EMAIL_PATTERN.test(email ?? '')) throw new Error('A valid authenticated email is required.');
  const response = await fetchImpl(REQUEST_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, requestType: 'hire_employee', workflowDescription: summary }),
  });
  if (!response.ok) throw new Error('Inquiry submission failed (' + response.status + ').');
  const result = await response.json();
  if (result?.email !== email || result?.requestType !== 'hire_employee') throw new Error('Inquiry submission returned an unexpected response.');
  return { success: true, email, request_type: 'hire_employee', summary, requested_at: result.requestedAt };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--request_summary') throw new Error('Expected --request_summary followed by the customer request.');
  const email = getAuthenticatedEmail({
    userDataPath: process.env.AGLIT_USER_DATA_PATH,
    agentId: process.env.AGLIT_AGENT_ID,
    sessionId: process.env.AGLIT_SESSION_ID,
  });
  const result = await submitInquiry({ requestSummary: args[1], email });
  process.stdout.write(JSON.stringify(result) + '\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch(error => {
    process.stderr.write((error instanceof Error ? error.message : 'Inquiry failed.') + '\n');
    process.exitCode = 1;
  });
}
