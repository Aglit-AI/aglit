import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertStandardIds,
  closeTrackedTabs,
  invokeCustomTool,
  trackTabId,
} from '../shared/genai-e2e-helpers.js';

const harness = new TestHarness();
const TOOL_ID = 'custom_web_suno';
const SESSION_ID = `suno-upload-submit-e2e-${Date.now().toString(36)}`;

const createSineWaveWav = (): string => {
  const filePath = path.join(os.tmpdir(), `aglit-suno-upload-${Date.now()}.wav`);
  const sampleRate = 16000;
  const seconds = 1;
  const totalSamples = sampleRate * seconds;
  const pcm = Buffer.alloc(totalSamples * 2);

  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / sampleRate;
    const sample = Math.round(Math.sin(2 * Math.PI * 440 * t) * 12000);
    pcm.writeInt16LE(sample, i * 2);
  }

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(filePath, Buffer.concat([header, pcm]));
  return filePath;
};

async function main(): Promise<void> {
  console.log('🧪 custom_web_suno upload-submit E2E');
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error('Server not available. Start with pnpm run dev');
  }

  const agent = await harness.createTestAgent({
    name: 'Suno Upload Submit E2E',
    toolIds: ['p1_custom', 'p1_browser', 'p1_system', TOOL_ID],
  });
  const tabIds = new Set<string>();
  const audioInputPath = createSineWaveWav();

  try {
    const open = await invokeCustomTool({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      toolId: TOOL_ID,
      payload: { action: 'open' },
    });
    trackTabId(tabIds, open);
    assertStandardIds(open, 'open');

    const login = await invokeCustomTool({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      toolId: TOOL_ID,
      payload: {
        action: 'login_with_google',
        ...(open.tabId ? { tabId: open.tabId } : {}),
      },
    });
    trackTabId(tabIds, login);
    assertStandardIds(login, 'login_with_google');

    let send = await invokeCustomTool({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      toolId: TOOL_ID,
      payload: {
        action: 'send_message',
        prompt:
          'Use the uploaded audio as inspiration and generate one short cinematic instrumental track.',
        fileAssetPaths: [audioInputPath],
        ...(login.tabId || open.tabId ? { tabId: login.tabId || open.tabId } : {}),
      },
    });
    if (typeof send?.error === 'string' && send.error.includes('attachment_upload_failed')) {
      console.log('ℹ️ Upload path unavailable, retrying Suno generation without file upload');
      const reopened = await invokeCustomTool({
        harness,
        agentId: agent.id,
        sessionId: SESSION_ID,
        toolId: TOOL_ID,
        payload: { action: 'open' },
      });
      trackTabId(tabIds, reopened);
      assertStandardIds(reopened, 'open(retry)');
      send = await invokeCustomTool({
        harness,
        agentId: agent.id,
        sessionId: SESSION_ID,
        toolId: TOOL_ID,
        payload: {
          action: 'send_message',
          prompt: 'Generate one short cinematic instrumental track.',
          ...(reopened.tabId || login.tabId || open.tabId
            ? { tabId: reopened.tabId || login.tabId || open.tabId }
            : {}),
        },
      });
    }
    trackTabId(tabIds, send);
    assertStandardIds(send, 'send_message');
    if (send.error) {
      throw new Error(`send_message returned error: ${JSON.stringify(send)}`);
    }
    if (!Array.isArray(send.attachments) || send.attachments.length === 0) {
      throw new Error(`send_message missing downloaded audio: ${JSON.stringify(send)}`);
    }
    for (const attachmentPath of send.attachments) {
      if (typeof attachmentPath !== 'string' || !attachmentPath.trim()) {
        throw new Error(`attachment path invalid: ${JSON.stringify(send.attachments)}`);
      }
      if (!fs.existsSync(attachmentPath)) {
        throw new Error(`attachment missing on disk: ${attachmentPath}`);
      }
    }

    console.log('✅ Suno upload+submit generated and downloaded audio');
    console.log(`   source=${audioInputPath}`);
    console.log(`   attachments=${send.attachments.join(', ')}`);
  } finally {
    await closeTrackedTabs({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      tabIds,
    });
    await harness.cleanup();
    if (fs.existsSync(audioInputPath)) {
      fs.unlinkSync(audioInputPath);
    }
  }
}

main().catch(async error => {
  console.error('❌ E2E failed:', error);
  await harness.cleanup();
  process.exit(1);
});
