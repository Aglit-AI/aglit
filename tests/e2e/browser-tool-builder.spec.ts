import fs from 'fs';
import fetch from 'node-fetch';
import { test, expect, ElectronApplication } from '@playwright/test';

import {
  ensurePlaywrightBrowsersInstalled,
  launchDesktopApp,
  waitForAgentList,
  waitForHealth,
} from './utils/desktop-app';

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

      for (let attempt = 0; attempt < 6; attempt += 1) {
        const overlay = window
          .locator('div[class*="fixed"][class*="inset-0"][class*="backdrop"]')
          .first();
        const overlayCount = await overlay.count();
        if (overlayCount === 0) {
          break;
        }

        if (attempt === 0) {
          try {
            const overlayPreview = await overlay.innerText();
            if (overlayPreview) {
              console.log('[e2e] Detected modal overlay content:', overlayPreview.slice(0, 200));
            }
            const overlayButtons = await overlay.locator('button').allTextContents();
            if (overlayButtons.length > 0) {
              console.log('[e2e] Modal buttons:', overlayButtons);
            }
            const closeCandidate = await overlay.locator('button[aria-label="Close dialog"]').count();
            console.log('[e2e] Close button count:', closeCandidate);
          } catch (error) {
            // ignore preview failure
          }
        }

        const closeButton = overlay.locator('button[aria-label="Close dialog"]').first();
        if ((await closeButton.count()) > 0) {
          try {
            await closeButton.click({ timeout: 2000 });
            await window.waitForTimeout(300);
            continue;
          } catch (error) {
            // Fall through to alternative dismissal paths
          }
        }

        const dismissalButton = overlay
          .locator('button', { hasText: /(close|dismiss|got it|continue|ok|okay)/i })
          .first();
        if ((await dismissalButton.count()) > 0) {
          try {
            await dismissalButton.click({ timeout: 2000 });
            await window.waitForTimeout(300);
            continue;
          } catch (error) {
            // If click fails, attempt escape below
          }
        }

        try {
          await window.keyboard.press('Escape');
          await window.waitForTimeout(300);
        } catch (error) {
          break;
        }
      }

      const createButton = window.locator('button', { hasText: 'Create' }).first();
      await expect(createButton).toBeVisible({ timeout: 30_000 });
      await window.evaluate(() => {
        try {
          (window as any).aglitOpenBrowserToolCreator?.();
        } catch (error) {
          // ignore
        }
      });

      const nameInput = window.locator('input[placeholder="e.g. Yahoo Finance index fetcher"]');
      await expect(nameInput).toBeVisible({ timeout: 20_000 });
      await nameInput.fill('Yahoo Finance Indices Tool');

      const descriptionInput = window.locator(
        'textarea[placeholder="Describe the workflow, expected inputs, and desired output."]'
      );
      await descriptionInput.fill(
        'Navigate to Yahoo Finance and capture the NASDAQ, DOW, and NYSE index prices.'
      );

      const profileSelector = window.locator(`button:has-text("${profileName}")`).first();
      await expect(profileSelector).toBeVisible({ timeout: 10_000 });
      await profileSelector.click();

      await window.locator('button:has-text("Next")').last().click();

      const learnButton = window.locator('button:has-text("Learn from what I do")').first();
      await expect(learnButton).toBeVisible({ timeout: 10_000 });
      await learnButton.click();

      await window.locator('button:has-text("Next")').last().click();

      const addressBar = window.locator('input[aria-label="Browser address bar"]');
      await expect(addressBar).toBeVisible({ timeout: 60_000 });

      const goButton = addressBar.locator('xpath=ancestor::form[1]').locator('button[type="submit"]');

      const capturedActionsContainer = window
        .locator('div', {
          has: window.locator('div:text("Captured Actions")'),
        })
        .first();
      const capturedActionItems = capturedActionsContainer.locator('ol li');

      const captureUrls = [
        'https://finance.yahoo.com/quote/%5ENDX',
        'https://finance.yahoo.com/quote/%5EDJI',
        'https://finance.yahoo.com/quote/%5ENYA',
      ];

      for (let index = 0; index < captureUrls.length; index += 1) {
        const url = captureUrls[index];
        await addressBar.fill(url);
        await goButton.click();

        await expect(capturedActionItems).toHaveCount(index + 1, { timeout: 60_000 });
        await expect(capturedActionItems.nth(index)).toContainText(url);

        await window.waitForTimeout(2000);
      }

      await window.locator('button:has-text("Next")').last().click();

      for (const url of captureUrls) {
        await expect(window.locator(`ol li:has-text("${url}")`).first()).toBeVisible({
          timeout: 15_000,
        });
      }

      await window.locator('button:has-text("Open Browser Tool Builder")').click();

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
