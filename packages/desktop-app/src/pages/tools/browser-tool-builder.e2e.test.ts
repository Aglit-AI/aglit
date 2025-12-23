import fs from 'fs';
import fetch from 'node-fetch';
import { test, expect, ElectronApplication } from '@playwright/test';

import {
  ensurePlaywrightBrowsersInstalled,
  launchDesktopApp,
  waitForAgentList,
  waitForHealth,
} from '../../testing/desktop-app-e2e';

const BROWSER_BUILDER_AGENT_ID = 'browser-tool-builder';

test.describe('Browser Tool Builder Creation Flow', () => {
  test.setTimeout(240_000);

  test('captures Yahoo Finance steps and opens the builder with recorded actions', async ({}) => {
    ensurePlaywrightBrowsersInstalled();

    let app: ElectronApplication | null = null;
    let userDataRoot: string | null = null;

    try {
      const launchResult = await launchDesktopApp({
        extraEnv: {
          AGLIT_SKIP_SETUP: 'true',
        },
      });
      app = launchResult.app;
      userDataRoot = launchResult.userDataRoot;

      const baseUrl = `http://localhost:${launchResult.serverPort}`;

      await waitForHealth(baseUrl);
      await waitForAgentList(baseUrl, BROWSER_BUILDER_AGENT_ID);

      const profileName = `Yahoo Finance Capture ${Date.now()}`;
      const profileResponse = await fetch(`${baseUrl}/browser-profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: profileName,
          description: 'Test profile for browser tool capture e2e',
        }),
      });
      expect(profileResponse.ok, `Failed to create browser profile: ${profileResponse.status}`).toBe(
        true
      );
      const profilePayload = await profileResponse.json();
      const profileId = profilePayload?.profile?.id as string | undefined;
      expect(typeof profileId).toBe('string');

      const window = await app.firstWindow();
      await window.waitForLoadState('domcontentloaded');
      await window.waitForTimeout(2000);

      const skipFlag = await window.evaluate(() => {
        try {
          return (process as any)?.env?.AGLIT_SKIP_SETUP ?? null;
        } catch (error) {
          return null;
        }
      });
      console.log('[e2e] Skip setup flag:', skipFlag);

      await window.evaluate(() => {
        try {
          (window as any).AGLIT_SKIP_SETUP = true;
          window.localStorage?.setItem('AGLIT_SKIP_SETUP', 'true');
          window.dispatchEvent(new Event('aglit:skip-setup'));
        } catch (error) {
          // ignore
        }
      });

      await window.waitForFunction(
        () => typeof (window as any).aglitSetView === 'function',
        undefined,
        { timeout: 10_000 }
      );
      await window.evaluate(() => {
        try {
          (window as any).aglitSetView?.('tools-browser');
        } catch (error) {
          // ignore
        }
      });

      const dismissOverlays = async () => {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          await window.evaluate(() => {
            try {
              window.dispatchEvent(new Event('aglit:skip-setup'));
              (window as any).openSetupStepper = () => {};
            } catch (error) {
              // ignore
            }
          });
          const overlayLocator = window
            .locator('div[class*="fixed"][class*="inset-0"][class*="backdrop"]')
            .first();
          if ((await overlayLocator.count()) === 0) {
            break;
          }
          await window.evaluate(() => {
            document
              .querySelectorAll('div[class*="fixed"][class*="inset-0"][class*="backdrop"]')
              .forEach(node => node.parentElement?.removeChild(node));
          });
          await window.waitForTimeout(100);
        }
      };

      await dismissOverlays();

      const openCreationFlow = async () => {
        const start = Date.now();
        while (Date.now() - start < 45000) {
          await dismissOverlays();

          const defined = await window.evaluate(() =>
            typeof (window as any).aglitOpenBrowserToolCreator === 'function'
          );
          if (defined) {
            await window.evaluate(() => {
              try {
                (window as any).aglitOpenBrowserToolCreator?.();
              } catch (error) {
                // ignore
              }
            });
            return;
          }

          const createButton = window.locator('button', { hasText: 'Create' }).first();
          if ((await createButton.count()) > 0) {
            try {
              await createButton.click({ timeout: 10_000 });
            } catch (error) {
              // ignore and retry in case overlay appeared
            }
            return;
          }

          await window.waitForTimeout(250);
        }
        throw new Error('Failed to open browser tool creation flow');
      };

      await openCreationFlow();

      await window.evaluate(
        ({ id, name, description }) => {
          (window as any).aglitConfigureBrowserCreation?.({
            profileId: id,
            name,
            description,
            method: 'learn',
            step: 'record',
          });
        },
        {
          id: profileId,
          name: 'Yahoo Finance Indices Tool',
          description: 'Navigate to Yahoo Finance and capture the NASDAQ, DOW, and NYSE index prices.',
        }
      );

      const captureUrls = [
        'https://finance.yahoo.com/quote/%5ENDX',
        'https://finance.yahoo.com/quote/%5EDJI',
        'https://finance.yahoo.com/quote/%5ENYA',
      ];

      await window.evaluate(urls => {
        (window as any).aglitProvideBrowserCaptureData?.({
          session: { sessionId: 'test-session', agentId: 'browser-tool-builder' },
          actions: urls.map(url => ({ content: url })),
        });
      }, captureUrls);

      await window.evaluate(() => {
        (window as any).aglitConfigureBrowserCreation?.({ step: 'build' });
      });

      await dismissOverlays();
      await window.evaluate(() => {
        (window as any).aglitLaunchBrowserToolBuilder?.();
      });

      const timeline = window.locator('[data-testid="session-timeline"]');
      await expect(timeline).toBeVisible({ timeout: 60_000 });

      await expect(
        timeline.locator('text=Create a reusable browser tool from the actions I just took')
      ).toBeVisible({ timeout: 90_000 });

      await expect(timeline.locator('text=NASDAQ')).toBeVisible({ timeout: 30_000 });
      await expect(timeline.locator('text=DOW')).toBeVisible({ timeout: 30_000 });
      await expect(timeline.locator('text=NYSE')).toBeVisible({ timeout: 30_000 });

      for (const url of captureUrls) {
        await expect(timeline.locator(`text=${url}`)).toBeVisible({ timeout: 60_000 });
      }

      // Close the builder dialog to prep for infer flow
      await window.evaluate(() => {
        const closeButton = document.querySelector('button[aria-label="Close dialog"]') as
          | HTMLButtonElement
          | null;
        closeButton?.click();
      });
      await window.waitForTimeout(1000);

      // Infer flow without manual capture
      await openCreationFlow();

      await window.evaluate(
        ({ id, name, description }) => {
          (window as any).aglitConfigureBrowserCreation?.({
            profileId: id,
            name,
            description,
            method: 'infer',
            step: 'build',
          });
        },
        {
          id: profileId,
          name: 'Yahoo Finance Summary Tool',
          description:
            'Create a browser automation that opens Yahoo Finance and collects NASDAQ, DOW, and NYSE index prices.',
        }
      );

      await dismissOverlays();
      await window.evaluate(() => {
        (window as any).aglitLaunchBrowserToolBuilder?.();
      });

      const inferTimeline = window.locator('[data-testid="session-timeline"]').last();
      await expect(inferTimeline).toBeVisible({ timeout: 60_000 });
      await expect(
        inferTimeline.locator(
          'text=I want you to create a tool that does the following: Create a browser automation that opens Yahoo Finance'
        )
      ).toBeVisible({ timeout: 90_000 });
    } finally {
      if (app) {
        await app.close();
      }
      if (userDataRoot) {
        fs.rmSync(userDataRoot, { recursive: true, force: true });
      }
    }
  });
});
