/// <reference types="jest" />
/** @jest-environment node */

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

if (!(globalThis as any).ReadableStream) {
  (globalThis as any).ReadableStream = ReadableStream;
}
if (!(globalThis as any).MessagePort) {
  (globalThis as any).MessagePort = MessagePort;
}
if (!(globalThis as any).MessageChannel) {
  (globalThis as any).MessageChannel = MessageChannel;
}

import 'reflect-metadata';

import { createDesktopAppTestHarness } from '../../testing/ipc-test-harness';

describe('AgentManagementService custom-tool fallback hints', () => {
  it('rejects a direct private Sheets image request before approval', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const result = service.validateSheetsImageRequestBeforeApproval('custom_web_google_sheets', {
      action: 'insert_image_in_cell',
      body: { imagePath: '/tmp/proof.png' },
    });
    expect(result?.isError).toBe(true);
    const content = result?.content?.[0];
    const error = JSON.parse(content?.type === 'text' ? content.text : '{}');
    expect(error.error).toContain('import_workbook');
    expect(error.invalidParameter).toBe('body.allowAnyoneWithLink');
    expect(
      service.validateSheetsImageRequestBeforeApproval('custom_web_google_sheets', {
        action: 'insert_image_in_cell',
        body: { imagePath: '/tmp/proof.png', allowAnyoneWithLink: true },
      })
    ).toBeNull();
  });

  it('rejects a private Sheets image insertion before approval', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const result = await service.validateCustomToolInvocationBeforeApproval(
      {
        action: 'invoke',
        x_aglit_tool_name: 'custom_web_google_sheets',
        payload: { action: 'insert_image_in_cell', body: { imagePath: '/tmp/proof.png' } },
      },
      {
        findTool: jest.fn().mockResolvedValue({
          id: 'custom_web_google_sheets',
          providerType: 'local',
          inputSchema: {},
        }),
      }
    );
    expect(result?.isError).toBe(true);
    const content = result?.content?.[0];
    const error = JSON.parse(content?.type === 'text' ? content.text : '{}');
    expect(error.error).toContain('import_workbook');
    expect(error.invalidParameter).toBe('body.allowAnyoneWithLink');
  });

  it('returns p1_browser fallback metadata when custom tool reference is invalid', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const result = await service.validateCustomToolInvocationBeforeApproval(
      {
        action: 'invoke',
        x_aglit_tool_name: 'custom_web_slack',
        payload: {
          action: 'open',
        },
      },
      {
        findTool: jest.fn().mockResolvedValue(undefined),
      }
    );

    expect(result).not.toBeNull();
    expect(result?.isError).toBe(true);

    const text = result?.content?.[0]?.type === 'text' ? result.content[0].text : '';
    const payload = JSON.parse(text);
    expect(payload).toEqual(
      expect.objectContaining({
        code: 'INVALID_TOOL_REFERENCE',
        fallbackToolId: 'p1_browser',
        fallbackReason: 'custom_tool_unavailable',
      })
    );
    expect(String(payload.nextStepHint || '')).toContain('p1_browser');
  });

  it('accepts a direct local custom-tool match when the provider cache misses', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    service.localToolsProviderService = {
      findCustomTool: jest.fn().mockResolvedValue({
        id: 'custom_web_chatgpt',
        tool: {
          id: 'custom_web_chatgpt',
          name: 'ChatGPT',
        },
      }),
    };

    const result = await service.validateCustomToolInvocationBeforeApproval(
      {
        action: 'invoke',
        x_aglit_tool_name: 'custom_web_chatgpt',
        payload: {
          action: 'send_message',
        },
      },
      {
        findTool: jest.fn().mockResolvedValue(undefined),
      }
    );

    expect(result).toBeNull();
    expect(service.localToolsProviderService.findCustomTool).toHaveBeenCalledWith(
      'custom_web_chatgpt'
    );
  });
});
