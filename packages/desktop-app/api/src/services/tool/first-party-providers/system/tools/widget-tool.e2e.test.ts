import path from 'path';

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;

const getResultData = (result: any) => result?.rawResult?._meta?.result ?? result?.rawResult ?? {};

describe('Widget tool (p1_widget) E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let referenceId: string | null = null;
  let createdReference = false;
  let widgetId: string | null = null;
  let initialData: Record<string, unknown> | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
      return;
    }

    const packagePath = path.resolve(process.cwd(), 'packages/aglit-workspace');
    const trackResponse = await fetch(`${harness.baseUrl}/system/package-resources/references`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceType: 'local_path',
        packagePath,
        updatePreference: 'latest',
      }),
    });

    if (!trackResponse.ok) {
      throw new Error(`Failed to track local package reference: ${await trackResponse.text()}`);
    }
    createdReference = trackResponse.status === 201;

    const trackPayload = (await trackResponse.json()) as {
      reference?: { id?: string };
    };
    referenceId = trackPayload.reference?.id ?? null;
    if (!referenceId) {
      throw new Error('Reference id was not returned from package tracking route.');
    }

    const resourcesResponse = await fetch(
      `${harness.baseUrl}/system/package-resources/references/${encodeURIComponent(referenceId)}/resources`
    );
    if (!resourcesResponse.ok) {
      throw new Error(`Failed to read reference resources: ${await resourcesResponse.text()}`);
    }
    const resourcesPayload = (await resourcesResponse.json()) as {
      resources?: { widgets?: Array<{ id?: string }> };
    };
    const widgets = Array.isArray(resourcesPayload.resources?.widgets)
      ? resourcesPayload.resources?.widgets
      : [];
    widgetId =
      widgets.find(widget => typeof widget.id === 'string' && widget.id.length > 0)?.id ?? null;
    if (!widgetId) {
      throw new Error('No managed widgets were returned for the tracked reference.');
    }

    const initialGet = await harness.executeToolUntyped(
      'p1_widget',
      {
        action: 'get',
        widgetId,
      },
      'root-agent'
    );
    if (initialGet.success) {
      const initialResult = getResultData(initialGet) as { data?: Record<string, unknown> };
      initialData =
        initialResult.data && typeof initialResult.data === 'object' ? initialResult.data : null;
    }
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (!serverAvailable) return;

    if (widgetId && initialData) {
      await harness.executeToolUntyped(
        'p1_widget',
        {
          action: 'create',
          widgetId,
          overwrite: true,
          ...initialData,
        },
        'root-agent'
      );
    }

    if (createdReference && referenceId) {
      await fetch(`${harness.baseUrl}/system/package-resources/references/${referenceId}`, {
        method: 'DELETE',
      });
    }

    await harness.cleanup();
  });

  it(
    'creates, updates, gets, and deletes runtime widget data for managed widgets',
    async () => {
      if (!serverAvailable || !widgetId) return;

      const createResult = await harness.executeToolUntyped(
        'p1_widget',
        {
          action: 'create',
          widgetId,
          overwrite: true,
          status: 'ok',
          payload: {
            label: 'E2E Downloads',
            value: 101,
            delta: '+7.1%',
          },
          media: [
            {
              id: 'dashboard',
              type: 'url',
              label: 'Dashboard',
              url: 'https://analytics.google.com/',
            },
          ],
        },
        'root-agent'
      );
      expect(createResult.success).toBe(true);

      const getAfterCreate = await harness.executeToolUntyped(
        'p1_widget',
        {
          action: 'get',
          widgetId,
        },
        'root-agent'
      );
      expect(getAfterCreate.success).toBe(true);
      const createdData = getResultData(getAfterCreate) as { data?: Record<string, unknown> };
      expect(createdData.data?.status).toBe('ok');
      expect((createdData.data?.payload as Record<string, unknown> | undefined)?.label).toBe(
        'E2E Downloads'
      );

      const updateResult = await harness.executeToolUntyped(
        'p1_widget',
        {
          action: 'update',
          widgetId,
          status: 'stale',
          payload: {
            label: 'E2E Downloads',
            value: 202,
            delta: '+12.5%',
          },
          error: 'Data source delayed',
        },
        'root-agent'
      );
      expect(updateResult.success).toBe(true);

      const getAfterUpdate = await harness.executeToolUntyped(
        'p1_widget',
        {
          action: 'get',
          widgetId,
        },
        'root-agent'
      );
      expect(getAfterUpdate.success).toBe(true);
      const updatedData = getResultData(getAfterUpdate) as { data?: Record<string, unknown> };
      expect(updatedData.data?.status).toBe('stale');
      expect((updatedData.data?.payload as Record<string, unknown> | undefined)?.value).toBe(202);
      expect(updatedData.data?.error).toBe('Data source delayed');

      const deleteResult = await harness.executeToolUntyped(
        'p1_widget',
        {
          action: 'delete',
          widgetId,
        },
        'root-agent'
      );
      expect(deleteResult.success).toBe(true);
      const deleteData = getResultData(deleteResult) as { deleted?: boolean };
      expect(deleteData.deleted).toBe(true);

      const getAfterDelete = await harness.executeToolUntyped(
        'p1_widget',
        {
          action: 'get',
          widgetId,
        },
        'root-agent'
      );
      expect(getAfterDelete.success).toBe(false);
    },
    TEST_TIMEOUT_MS
  );
});
