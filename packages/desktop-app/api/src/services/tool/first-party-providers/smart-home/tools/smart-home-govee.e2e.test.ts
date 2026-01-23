/**
 * smart-home-govee.e2e.test.ts
 *
 * E2E check for Govee local/BLE integration flows.
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/smart-home/tools/smart-home-govee.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

type StartIntegrationResult = {
  action?: string;
  success?: boolean;
  baseUrl?: string;
  providerId?: string;
  flow?: {
    type?: string;
    reason?: string;
    handler?: string;
    flow_id?: string;
    [key: string]: unknown;
  };
};

type ListDevicesResult = {
  action?: string;
  success?: boolean;
  devices?: Array<{
    name?: string;
    manufacturer?: string;
    model?: string;
    entities?: Array<{ entity_id?: string }>;
  }>;
};

const harness = new TestHarness();

const runDiagnostics = async (): Promise<Record<string, unknown>> => {
  const result = await harness.executeTool(
    'p1_device',
    { device: 'smart_home', action: 'diagnose_govee' },
    'root-agent'
  );

  if (!result.success) {
    console.error('diagnose_govee failed', result.error || result.response);
    return { error: result.error || result.response || 'diagnose_failed' };
  }

  const metaResult = result.rawResult?._meta?.result as
    | { diagnostics?: Record<string, unknown> }
    | undefined;
  if (metaResult?.diagnostics) {
    return metaResult.diagnostics;
  }

  const responseText = result.response || '';
  const jsonStart = responseText.indexOf('{');
  const jsonEnd = responseText.lastIndexOf('}');
  const jsonPayload =
    jsonStart >= 0 && jsonEnd > jsonStart
      ? responseText.slice(jsonStart, jsonEnd + 1)
      : responseText;
  try {
    const payload = JSON.parse(jsonPayload) as { diagnostics?: Record<string, unknown> };
    return payload?.diagnostics || payload || {};
  } catch {
    return { error: 'diagnostics_parse_failed', raw: responseText };
  }
};

const runFlow = async (providerId: string): Promise<StartIntegrationResult> => {
  const result = await harness.executeTool(
    'p1_device',
    { device: 'smart_home', action: 'start_integration', args: { providerId } },
    'root-agent'
  );

  if (!result.success) {
    throw new Error(`start_integration failed (${providerId}): ${result.error || result.response}`);
  }

  const metaResult = result.rawResult?._meta?.result as StartIntegrationResult | undefined;
  if (metaResult) {
    return metaResult;
  }

  const responseText = result.response || '';
  const jsonStart = responseText.indexOf('{');
  const jsonEnd = responseText.lastIndexOf('}');
  const jsonPayload =
    jsonStart >= 0 && jsonEnd > jsonStart
      ? responseText.slice(jsonStart, jsonEnd + 1)
      : responseText;
  try {
    return JSON.parse(jsonPayload) as StartIntegrationResult;
  } catch {
    throw new Error(`Unable to parse start_integration payload for ${providerId}.`);
  }
};

const listDevices = async (): Promise<ListDevicesResult> => {
  const result = await harness.executeTool(
    'p1_device',
    { device: 'smart_home', action: 'list_devices' },
    'root-agent'
  );

  if (!result.success) {
    throw new Error(`list_devices failed: ${result.error || result.response}`);
  }

  const metaResult = result.rawResult?._meta?.result as ListDevicesResult | undefined;
  if (metaResult) {
    return metaResult;
  }

  const responseText = result.response || '';
  const jsonStart = responseText.indexOf('{');
  const jsonEnd = responseText.lastIndexOf('}');
  const jsonPayload =
    jsonStart >= 0 && jsonEnd > jsonStart
      ? responseText.slice(jsonStart, jsonEnd + 1)
      : responseText;
  try {
    return JSON.parse(jsonPayload) as ListDevicesResult;
  } catch {
    throw new Error('Unable to parse list_devices payload.');
  }
};

async function main() {
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error('Server not available. Start with "pnpm run dev".');
  }

  const diagnostics = await runDiagnostics();

  const providers = ['govee_light_local', 'govee_ble'];
  const results: Array<StartIntegrationResult> = [];
  const ignoredAborts: Array<{ providerId: string; reason: string }> = [];

  for (const providerId of providers) {
    const flowResult = await runFlow(providerId);
    results.push(flowResult);
    if (flowResult.flow?.type === 'abort') {
      const reason = flowResult.flow?.reason || 'unknown';
      if (providerId === 'govee_ble' && reason === 'no_devices_found') {
        ignoredAborts.push({ providerId, reason });
        continue;
      }
      if (providerId === 'govee_light_local' && reason === 'single_instance_allowed') {
        ignoredAborts.push({ providerId, reason });
        continue;
      }
      console.error('Diagnostics snapshot:', diagnostics);
      throw new Error(`Integration flow aborted for ${providerId}: ${reason}`);
    }
  }

  const devicesResult = await listDevices();
  const devices = devicesResult.devices ?? [];
  const goveeDevices = devices.filter(device =>
    [device.manufacturer, device.model, device.name]
      .filter(Boolean)
      .some(value => String(value).toLowerCase().includes('govee'))
  );

  if (goveeDevices.length === 0) {
    console.error('No Govee devices found after integration flows.', {
      devices: devices.map(device => ({
        name: device.name,
        manufacturer: device.manufacturer,
        model: device.model,
        entityCount: device.entities?.length ?? 0,
      })),
      flowResults: results,
      ignoredAborts,
    });
    throw new Error('Expected at least one Govee device after integrations.');
  }

  console.log(`✅ Found ${goveeDevices.length} Govee device(s).`);
  process.exit(0);
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;

if (IS_JEST) {
  describe('Smart home Govee E2E (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch(error => {
    console.error('❌ smart-home-govee.e2e.test.ts failed:', error);
    process.exit(1);
  });
}
