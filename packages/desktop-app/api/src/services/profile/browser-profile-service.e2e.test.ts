/**
 * Integration test for browser security functionality
 * Tests the API endpoints and security argument generation
 */

import { describe, test, expect, beforeAll, afterAll } from '@jest/globals';

const API_BASE = 'http://localhost:8081';

interface BrowserSecuritySettings {
  allowedOrigins?: string[];
  blockedOrigins?: string[];
}

interface BrowserProfile {
  id: string;
  name: string;
  description: string;
  settings?: {
    securitySettings?: BrowserSecuritySettings;
  };
}

interface CreateProfileRequest {
  name: string;
  description: string;
  settings?: {
    securitySettings?: BrowserSecuritySettings;
  };
}

describe('Browser Security API Integration', () => {
  let testProfileId: string | null = null;

  beforeAll(async () => {
    // Wait for server to be ready
    let retries = 30;
    while (retries > 0) {
      try {
        const response = await fetch(`${API_BASE}/health`);
        if (response.ok) break;
      } catch (error) {
        // Server not ready yet
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
      retries--;
    }

    if (retries === 0) {
      throw new Error('Server did not start within 30 seconds');
    }
  });

  afterAll(async () => {
    // Clean up test profile if it exists
    if (testProfileId) {
      try {
        await fetch(`${API_BASE}/browser-profiles/${testProfileId}`, {
          method: 'DELETE',
        });
      } catch (error) {
        console.warn('Failed to clean up test profile:', error);
      }
    }
  });

  test('should create a browser profile with security settings', async () => {
    const profileData: CreateProfileRequest = {
      name: 'Integration Test Profile',
      description: 'Testing security settings integration',
      settings: {
        securitySettings: {
          allowedOrigins: ['https://company.com', 'https://*.trusted.com'],
          blockedOrigins: ['https://*.ads.com', 'https://malicious.com'],
        },
      },
    };

    const response = await fetch(`${API_BASE}/browser-profiles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(profileData),
    });

    expect(response.status).toBe(201);

    const result = await response.json();
    expect(result.profile).toBeDefined();
    expect(result.profile.name).toBe('Integration Test Profile');
    expect(result.profile.settings.securitySettings).toEqual({
      allowedOrigins: ['https://company.com', 'https://*.trusted.com'],
      blockedOrigins: ['https://*.ads.com', 'https://malicious.com'],
    });

    testProfileId = result.profile.id;
  });

  test('should retrieve the created profile with security settings', async () => {
    expect(testProfileId).toBeDefined();

    const response = await fetch(`${API_BASE}/browser-profiles/${testProfileId}`);
    expect(response.status).toBe(200);

    const result = await response.json();
    expect(result.profile.settings.securitySettings).toEqual({
      allowedOrigins: ['https://company.com', 'https://*.trusted.com'],
      blockedOrigins: ['https://*.ads.com', 'https://malicious.com'],
    });
  });

  test('should generate correct security arguments for Chromium', async () => {
    expect(testProfileId).toBeDefined();

    // Get the profile
    const response = await fetch(`${API_BASE}/browser-profiles/${testProfileId}`);
    const result = await response.json();
    const settings = result.profile.settings.securitySettings;

    // Simulate BrowserProfileService.getSecurityArguments()
    const args: string[] = [];

    if (settings.blockedOrigins?.length) {
      args.push(`--blocked-origins=${settings.blockedOrigins.join(',')}`);
    }

    if (settings.allowedOrigins?.length) {
      args.push(`--allowed-origins=${settings.allowedOrigins.join(',')}`);
    }

    // Verify the generated arguments
    expect(args).toHaveLength(2);
    expect(args).toContain('--blocked-origins=https://*.ads.com,https://malicious.com');
    expect(args).toContain('--allowed-origins=https://company.com,https://*.trusted.com');
  });

  test('should create a profile with no security settings (allow all)', async () => {
    const profileData: CreateProfileRequest = {
      name: 'No Security Profile',
      description: 'Profile with no security restrictions',
      // No security settings
    };

    const response = await fetch(`${API_BASE}/browser-profiles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(profileData),
    });

    expect(response.status).toBe(201);

    const result = await response.json();
    expect(result.profile.settings.securitySettings).toBeUndefined();

    // Simulate security args generation - should be empty
    const settings = result.profile.settings.securitySettings;
    const args: string[] = [];

    if (settings?.blockedOrigins?.length) {
      args.push(`--blocked-origins=${settings.blockedOrigins.join(',')}`);
    }

    if (settings?.allowedOrigins?.length) {
      args.push(`--allowed-origins=${settings.allowedOrigins.join(',')}`);
    }

    expect(args).toHaveLength(0); // No restrictions = no arguments

    // Clean up this profile
    await fetch(`${API_BASE}/browser-profiles/${result.profile.id}`, {
      method: 'DELETE',
    });
  });

  test('should create a profile with only blocked origins', async () => {
    const profileData: CreateProfileRequest = {
      name: 'Block Only Profile',
      description: 'Profile that only blocks certain origins',
      settings: {
        securitySettings: {
          blockedOrigins: ['https://*.ads.com', 'https://*.tracker.com'],
          // No allowed origins specified
        },
      },
    };

    const response = await fetch(`${API_BASE}/browser-profiles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(profileData),
    });

    expect(response.status).toBe(201);

    const result = await response.json();
    const settings = result.profile.settings.securitySettings;

    // Generate security args
    const args: string[] = [];
    if (settings.blockedOrigins?.length) {
      args.push(`--blocked-origins=${settings.blockedOrigins.join(',')}`);
    }
    if (settings.allowedOrigins?.length) {
      args.push(`--allowed-origins=${settings.allowedOrigins.join(',')}`);
    }

    expect(args).toHaveLength(1);
    expect(args[0]).toBe('--blocked-origins=https://*.ads.com,https://*.tracker.com');

    // Clean up
    await fetch(`${API_BASE}/browser-profiles/${result.profile.id}`, {
      method: 'DELETE',
    });
  });

  test('should handle empty origin arrays as no restrictions', async () => {
    const profileData: CreateProfileRequest = {
      name: 'Empty Arrays Profile',
      description: 'Profile with empty security arrays',
      settings: {
        securitySettings: {
          allowedOrigins: [],
          blockedOrigins: [],
        },
      },
    };

    const response = await fetch(`${API_BASE}/browser-profiles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(profileData),
    });

    expect(response.status).toBe(201);

    const result = await response.json();
    const settings = result.profile.settings.securitySettings;

    // Generate security args
    const args: string[] = [];
    if (settings.blockedOrigins?.length) {
      args.push(`--blocked-origins=${settings.blockedOrigins.join(',')}`);
    }
    if (settings.allowedOrigins?.length) {
      args.push(`--allowed-origins=${settings.allowedOrigins.join(',')}`);
    }

    expect(args).toHaveLength(0); // Empty arrays = no restrictions

    // Clean up
    await fetch(`${API_BASE}/browser-profiles/${result.profile.id}`, {
      method: 'DELETE',
    });
  });

  test('should handle various origin formats correctly', async () => {
    const profileData: CreateProfileRequest = {
      name: 'Format Test Profile',
      description: 'Testing various origin formats',
      settings: {
        securitySettings: {
          allowedOrigins: [
            'https://example.com',
            'https://*.subdomain.com',
            'http://localhost:3000',
            'https://api.service.com:8080',
          ],
          blockedOrigins: [
            'https://*.ads.com',
            'http://malicious.com',
            'https://*.tracker.net',
          ],
        },
      },
    };

    const response = await fetch(`${API_BASE}/browser-profiles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(profileData),
    });

    expect(response.status).toBe(201);

    const result = await response.json();
    const settings = result.profile.settings.securitySettings;

    // Verify all origins are preserved correctly
    expect(settings.allowedOrigins).toHaveLength(4);
    expect(settings.blockedOrigins).toHaveLength(3);

    // Generate and verify arguments
    const blockedArg = `--blocked-origins=${settings.blockedOrigins.join(',')}`;
    const allowedArg = `--allowed-origins=${settings.allowedOrigins.join(',')}`;

    expect(blockedArg).toBe('--blocked-origins=https://*.ads.com,http://malicious.com,https://*.tracker.net');
    expect(allowedArg).toBe('--allowed-origins=https://example.com,https://*.subdomain.com,http://localhost:3000,https://api.service.com:8080');

    // Clean up
    await fetch(`${API_BASE}/browser-profiles/${result.profile.id}`, {
      method: 'DELETE',
    });
  });
});

export {};