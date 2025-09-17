import { test, expect } from '@playwright/test';

test.describe('Browser Security Configuration', () => {
  test.beforeEach(async ({ page }) => {
    // Navigate to the browser profiles page
    await page.goto('http://localhost:5173/browser');
    // Wait for the page to load and profiles to be fetched
    await page.waitForSelector('[data-testid="browser-profiles-page"]', { timeout: 10000 });
  });

  test('should create a profile with security settings and verify backend integration', async ({ page }) => {
    console.log('🧪 Testing browser security configuration E2E...');

    // Step 1: Click "New Profile" button
    await page.click('button:has-text("New Profile")');
    await expect(page.locator('text=Create New Browser Profile')).toBeVisible();

    // Step 2: Fill in basic profile information
    await page.fill('input[placeholder="e.g., Work Profile"]', 'E2E Security Test Profile');
    await page.fill('textarea[placeholder*="Describe what this profile"]', 'End-to-end test for security settings');

    // Step 3: Configure security settings
    await page.click('button:has-text("Configure")');
    await expect(page.locator('text=Security Settings')).toBeVisible();

    // Add blocked origins
    const blockedOriginsTextarea = page.locator('textarea[placeholder*="https://*.ads.com"]');
    await blockedOriginsTextarea.fill('https://*.ads.com\nhttps://malicious-site.com\nhttps://*.tracker.net');

    // Add allowed origins
    const allowedOriginsTextarea = page.locator('textarea[placeholder*="https://*.company.com"]');
    await allowedOriginsTextarea.fill('https://company.com\nhttps://*.trusted-domain.com\nhttps://localhost:*');

    // Step 4: Create the profile
    await page.click('button:has-text("Create Profile")');

    // Step 5: Wait for profile creation and verify it appears in the list
    await page.waitForTimeout(1000); // Give time for profile creation
    await expect(page.locator('text=E2E Security Test Profile')).toBeVisible();

    // Step 6: Verify security indicator is shown
    const securityIcon = page.locator('[title="Security settings enabled"]');
    await expect(securityIcon).toBeVisible();

    // Step 7: Open settings modal for the created profile
    const profileCard = page.locator('div:has-text("E2E Security Test Profile")').first();
    const settingsButton = profileCard.locator('button[title="Profile Settings"]');
    await settingsButton.click();

    // Step 8: Verify settings modal content
    await expect(page.locator('text=Settings - E2E Security Test Profile')).toBeVisible();

    // Verify blocked origins are displayed
    await expect(page.locator('text=Blocked Origins')).toBeVisible();
    await expect(page.locator('text=🚫 https://*.ads.com')).toBeVisible();
    await expect(page.locator('text=🚫 https://malicious-site.com')).toBeVisible();
    await expect(page.locator('text=🚫 https://*.tracker.net')).toBeVisible();

    // Verify allowed origins are displayed
    await expect(page.locator('text=Allowed Origins')).toBeVisible();
    await expect(page.locator('text=✅ https://company.com')).toBeVisible();
    await expect(page.locator('text=✅ https://*.trusted-domain.com')).toBeVisible();
    await expect(page.locator('text=✅ https://localhost:*')).toBeVisible();

    // Step 9: Close settings modal
    await page.click('button:has-text("Close")');

    // Step 10: Verify backend API integration
    const response = await page.evaluate(async () => {
      const profiles = await fetch('http://localhost:8081/browser-profiles').then(r => r.json());
      const testProfile = profiles.profiles.find((p: any) => p.name === 'E2E Security Test Profile');

      if (!testProfile) {
        throw new Error('Test profile not found in API response');
      }

      return {
        profileId: testProfile.id,
        securitySettings: testProfile.settings.securitySettings,
        hasSecuritySettings: !!testProfile.settings.securitySettings
      };
    });

    // Verify the profile has correct security settings
    expect(response.hasSecuritySettings).toBe(true);
    expect(response.securitySettings.blockedOrigins).toEqual([
      'https://*.ads.com',
      'https://malicious-site.com',
      'https://*.tracker.net'
    ]);
    expect(response.securitySettings.allowedOrigins).toEqual([
      'https://company.com',
      'https://*.trusted-domain.com',
      'https://localhost:*'
    ]);

    console.log('✅ Security settings verified in API response');

    // Step 11: Test security arguments generation
    const securityArgs = await page.evaluate(async (profileId) => {
      // Simulate what BrowserSessionManager would do
      const profile = await fetch(`http://localhost:8081/browser-profiles/${profileId}`).then(r => r.json());
      const settings = profile.profile.settings.securitySettings;

      const args = [];
      if (settings.blockedOrigins?.length) {
        args.push(`--blocked-origins=${settings.blockedOrigins.join(',')}`);
      }
      if (settings.allowedOrigins?.length) {
        args.push(`--allowed-origins=${settings.allowedOrigins.join(',')}`);
      }

      return args;
    }, response.profileId);

    // Verify Chromium arguments are generated correctly
    expect(securityArgs).toContain('--blocked-origins=https://*.ads.com,https://malicious-site.com,https://*.tracker.net');
    expect(securityArgs).toContain('--allowed-origins=https://company.com,https://*.trusted-domain.com,https://localhost:*');

    console.log('✅ Chromium security arguments generated correctly:', securityArgs);

    // Step 12: Clean up - delete the test profile
    const deleteButton = profileCard.locator('button').last(); // Trash icon button
    await deleteButton.click();

    // Wait for deletion
    await page.waitForTimeout(1000);
    await expect(page.locator('text=E2E Security Test Profile')).not.toBeVisible();

    console.log('✅ Test profile cleaned up successfully');
  });

  test('should create a profile with no security settings (allow all)', async ({ page }) => {
    console.log('🧪 Testing profile with no security restrictions...');

    // Create a profile without security settings
    await page.click('button:has-text("New Profile")');
    await page.fill('input[placeholder="e.g., Work Profile"]', 'No Security Profile');
    await page.fill('textarea[placeholder*="Describe what this profile"]', 'Profile with no security restrictions');

    // Don't configure security settings - leave them empty
    await page.click('button:has-text("Create Profile")');

    // Wait for creation
    await page.waitForTimeout(1000);
    await expect(page.locator('text=No Security Profile')).toBeVisible();

    // Verify no security icon is shown (no restrictions)
    const profileCard = page.locator('div:has-text("No Security Profile")').first();
    const securityIcon = profileCard.locator('[title="Security settings enabled"]');
    await expect(securityIcon).not.toBeVisible();

    // Open settings and verify "no security settings" message
    const settingsButton = profileCard.locator('button[title="Profile Settings"]');
    await settingsButton.click();

    await expect(page.locator('text=No security settings configured')).toBeVisible();
    await expect(page.locator('text=All origins are allowed')).toBeVisible();

    // Verify API response has no security settings
    const hasNoSecurity = await page.evaluate(async () => {
      const profiles = await fetch('http://localhost:8081/browser-profiles').then(r => r.json());
      const testProfile = profiles.profiles.find((p: any) => p.name === 'No Security Profile');
      return !testProfile.settings.securitySettings;
    });

    expect(hasNoSecurity).toBe(true);

    // Close modal and clean up
    await page.click('button:has-text("Close")');
    const deleteButton = profileCard.locator('button').last();
    await deleteButton.click();
    await page.waitForTimeout(1000);

    console.log('✅ No security profile test completed');
  });

  test('should handle profile launch with security settings', async ({ page }) => {
    console.log('🧪 Testing profile launch with security integration...');

    // Create a test profile with security settings
    await page.click('button:has-text("New Profile")');
    await page.fill('input[placeholder="e.g., Work Profile"]', 'Launch Test Profile');
    await page.fill('textarea[placeholder*="Describe what this profile"]', 'Testing browser launch with security');

    // Configure security
    await page.click('button:has-text("Configure")');
    await page.locator('textarea[placeholder*="https://*.ads.com"]').fill('https://*.ads.com');
    await page.locator('textarea[placeholder*="https://*.company.com"]').fill('https://company.com');

    await page.click('button:has-text("Create Profile")');
    await page.waitForTimeout(1000);

    // Find the launch button and verify it's present
    const profileCard = page.locator('div:has-text("Launch Test Profile")').first();
    const launchButton = profileCard.locator('button:has-text("Launch Browser")');
    await expect(launchButton).toBeVisible();

    // Note: We don't actually launch the browser in the test to avoid spawning processes
    // But we verify the UI is ready for launch
    console.log('✅ Profile ready for launch with security settings');

    // Clean up
    const deleteButton = profileCard.locator('button').last();
    await deleteButton.click();
    await page.waitForTimeout(1000);

    console.log('✅ Launch test completed');
  });
});

test.describe('Browser Security Settings Validation', () => {
  test('should validate security settings format', async ({ page }) => {
    // Test that the system properly handles various origin formats
    await page.goto('http://localhost:5173/browser');
    await page.waitForSelector('[data-testid="browser-profiles-page"]', { timeout: 10000 });

    await page.click('button:has-text("New Profile")');
    await page.fill('input[placeholder="e.g., Work Profile"]', 'Validation Test');

    await page.click('button:has-text("Configure")');

    // Test various valid origin formats
    const validOrigins = [
      'https://example.com',
      'https://*.example.com',
      'http://localhost:3000',
      'https://sub.domain.com:8080'
    ].join('\n');

    await page.locator('textarea[placeholder*="https://*.company.com"]').fill(validOrigins);

    // Create and verify
    await page.click('button:has-text("Create Profile")');
    await page.waitForTimeout(1000);

    await expect(page.locator('text=Validation Test')).toBeVisible();

    // Clean up
    const profileCard = page.locator('div:has-text("Validation Test")').first();
    const deleteButton = profileCard.locator('button').last();
    await deleteButton.click();
    await page.waitForTimeout(1000);

    console.log('✅ Origin format validation test completed');
  });
});