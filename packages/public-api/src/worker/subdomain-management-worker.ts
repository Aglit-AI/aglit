/**
 * Public API - Cloudflare Worker for Subdomain Management Service
 *
 * This worker handles RSA cryptographic verification for subdomain creation.
 * Uses the comprehensive SubdomainManagementService with Hono for clean routing.
 */

import {
  SubdomainRegistration,
  SubdomainRegistrationRequest,
  SubdomainUnregistrationRequest,
} from '@aglit-ai/types';
import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { CloudflareKVStorage } from '../core/cloudflare-kv-storage';
import { SubdomainManagementService } from '../core/services/subdomain-management-service';
import { WorkspaceSubdomainService } from '../core/services/workspace-subdomain-service';
import { AuthorizationService } from '../services/authorization-service';
import { UserInformationService } from '../core/services/user-information-service';

// Import Cloudflare Workers types
import type { KVNamespace } from '@cloudflare/workers-types';

interface Env {
  SUBDOMAIN_REGISTRY: KVNamespace;
  WORKSPACE_SUBDOMAIN_REGISTRY: KVNamespace;
  USER_REGISTRY: KVNamespace;
  EMAIL_TO_USER_ID: KVNamespace;
  USER_SESSIONS: KVNamespace;
  ENVIRONMENT: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  DEBUG?: string;
  RATE_LIMIT_WINDOW_MINUTES?: string;
  MAX_REQUESTS_PER_WINDOW?: string;
}

type Variables = {
  managementService: SubdomainManagementService;
  workspaceSubdomainService: WorkspaceSubdomainService;
  authService: AuthorizationService;
  userService: UserInformationService;
  authenticatedUser?: {
    email: string;
    userId?: string;
  };
};

// Create Hono app with type safety
const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// Initialize services middleware
app.use('*', async (c, next) => {
  const storage = new CloudflareKVStorage({
    namespace: 'SUBDOMAIN_REGISTRY',
    accountId: c.env.CLOUDFLARE_ACCOUNT_ID,
    // Workers use KV bindings directly; no Cloudflare API token required.
    apiToken: '',
    kv: c.env.SUBDOMAIN_REGISTRY,
  });
  const managementService = new SubdomainManagementService(storage);
  const workspaceSubdomainService = new WorkspaceSubdomainService(
    c.env.WORKSPACE_SUBDOMAIN_REGISTRY
  );
  const authService = new AuthorizationService(c.env.USER_SESSIONS);
  const userService = new UserInformationService(c.env.USER_REGISTRY, c.env.EMAIL_TO_USER_ID);

  c.set('managementService', managementService);
  c.set('workspaceSubdomainService', workspaceSubdomainService);
  c.set('authService', authService);
  c.set('userService', userService);

  await next();
});

const isAglitEmployeeEmail = (email: string): boolean =>
  email.trim().toLowerCase().endsWith('@aglit.ai');

const readAccessTokenFromCookie = (cookieHeader: string | null): string | null => {
  if (!cookieHeader) {
    return null;
  }
  const entry = cookieHeader
    .split(';')
    .map(part => part.trim())
    .find(part => part.startsWith('user_data='));
  if (!entry) {
    return null;
  }
  try {
    const rawValue = entry.slice('user_data='.length);
    const parsed = JSON.parse(decodeURIComponent(rawValue)) as { access_token?: unknown };
    return typeof parsed.access_token === 'string' && parsed.access_token.trim().length > 0
      ? parsed.access_token.trim()
      : null;
  } catch {
    return null;
  }
};

const requireAglitEmployee = async (
  c: Context<{ Bindings: Env; Variables: Variables }>,
  next: Next
) => {
  const authHeader = c.req.header('Authorization');
  const bearerToken =
    authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
  const accessToken = bearerToken || readAccessTokenFromCookie(c.req.header('Cookie') ?? null);
  if (!accessToken) {
    return c.json({ success: false, error: 'Unauthorized' }, 401);
  }

  const authService = c.get('authService');
  const userService = c.get('userService');
  const googleUserInfo = await authService.verifyGoogleToken(accessToken);
  if (!googleUserInfo?.email) {
    return c.json({ success: false, error: 'Invalid or expired access token' }, 401);
  }
  if (!isAglitEmployeeEmail(googleUserInfo.email)) {
    return c.json({ success: false, error: 'Forbidden' }, 403);
  }

  const existingUser = await userService.getUserByEmail(googleUserInfo.email);
  c.set('authenticatedUser', {
    email: googleUserInfo.email,
    userId: existingUser?.userId ?? existingUser?.id ?? undefined,
  });
  await next();
};

// Routes

// POST /register-chat - Register a new chat subdomain
app.post('/register-chat', async c => {
  try {
    const managementService = c.get('managementService');
    const requestData = (await c.req.json()) as SubdomainRegistrationRequest;
    const result = await managementService.register(requestData);
    return c.json(result, result.success ? 200 : 400);
  } catch (error) {
    console.error('Register chat subdomain error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// POST /unregister-chat - Unregister a chat subdomain
app.post('/unregister-chat', async c => {
  try {
    const managementService = c.get('managementService');
    const requestData = (await c.req.json()) as SubdomainUnregistrationRequest;
    const result = await managementService.unregister(requestData);
    return c.json(result, result.success ? 200 : 400);
  } catch (error) {
    console.error('Unregister chat subdomain error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// POST /revoke-chat - Revoke a chat subdomain without requiring RSA unregistration payload
app.post('/revoke-chat', async c => {
  try {
    const managementService = c.get('managementService');
    const requestData = (await c.req.json()) as { subdomainHash?: string };
    const subdomainHash =
      typeof requestData?.subdomainHash === 'string' ? requestData.subdomainHash.trim() : '';
    const result = await managementService.revoke(subdomainHash);
    return c.json(result, result.success ? 200 : 400);
  } catch (error) {
    console.error('Revoke chat subdomain error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// POST /register-workspace - Reserved for workspace vanity/domain registration
app.post('/register-workspace', requireAglitEmployee, async c => {
  try {
    const workspaceSubdomainService = c.get('workspaceSubdomainService');
    const authenticatedUser = c.get('authenticatedUser') as
      | { email?: string; userId?: string }
      | undefined;
    const requestData = (await c.req.json()) as {
      workspaceId?: string;
      deviceId?: string;
      subdomain?: string;
    };

    const record = await workspaceSubdomainService.register({
      workspaceId: typeof requestData.workspaceId === 'string' ? requestData.workspaceId : '',
      deviceId: typeof requestData.deviceId === 'string' ? requestData.deviceId : '',
      subdomain: typeof requestData.subdomain === 'string' ? requestData.subdomain : '',
      actorEmail: authenticatedUser?.email ?? '',
      actorUserId: authenticatedUser?.userId,
    });

    return c.json({
      success: true,
      workspace: record,
      url: `https://${record.subdomain}.aglit.ai`,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Failed to register workspace subdomain';
    const status = /already assigned|reserved|required|must use/i.test(message) ? 400 : 500;
    return c.json({ success: false, error: message }, status);
  }
});

// DELETE /unregister-workspace/:workspaceId - Remove an existing workspace vanity/domain registration
app.delete('/unregister-workspace/:workspaceId', requireAglitEmployee, async c => {
  try {
    const workspaceSubdomainService = c.get('workspaceSubdomainService');
    const workspaceId = c.req.param('workspaceId');
    const removedRecord = await workspaceSubdomainService.unregisterByWorkspaceId(workspaceId);
    if (!removedRecord) {
      return c.json({ success: false, error: 'Workspace subdomain not found.' }, 404);
    }

    return c.json({
      success: true,
      workspace: removedRecord,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to delete workspace subdomain';
    const status = /required/i.test(message) ? 400 : 500;
    return c.json({ success: false, error: message }, status);
  }
});

// GET /health - Health check
app.get('/health', async c => {
  return c.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    service: 'subdomain-management',
    version: '1.0.0',
  });
});

// Subdomain proxy handler - catch all other routes for subdomain access
app.get('*', async c => {
  const hostname = new URL(c.req.url).hostname;

  // Extract subdomain hash from hostname
  let subdomainHash: string;
  if (hostname.endsWith('.aglit.ai')) {
    subdomainHash = hostname.replace('.aglit.ai', '');
  } else {
    return c.json(
      {
        error: 'Invalid domain',
        hostname,
        allowedDomains: ['*.aglit.ai'],
      },
      400
    );
  }

  // Check if subdomain exists and is active
  try {
    const storage = new CloudflareKVStorage({
      namespace: 'SUBDOMAIN_REGISTRY',
      accountId: c.env.CLOUDFLARE_ACCOUNT_ID,
      // Workers use KV bindings directly; no Cloudflare API token required.
      apiToken: '',
      kv: c.env.SUBDOMAIN_REGISTRY,
    });
    const registration = await storage.get<SubdomainRegistration>(
      'subdomain-registry',
      `${subdomainHash}`
    );

    if (!registration || registration.status !== 'active') {
      return c.json(
        {
          error: 'Subdomain not found or inactive',
          subdomainHash,
          status: registration?.status || 'not_found',
          message: registration
            ? `Subdomain status: ${registration.status}`
            : 'Subdomain not registered',
        },
        404
      );
    }

    // Return agent access portal page
    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>Agent Access - ${subdomainHash}.aglit.ai</title>
          <meta charset="utf-8">
          <style>
            body { font-family: system-ui, -apple-system, sans-serif; margin: 40px; line-height: 1.6; }
            .container { max-width: 600px; margin: 0 auto; }
            .status { color: #10b981; font-weight: bold; }
            .subdomain { color: #6366f1; font-family: monospace; }
          </style>
        </head>
        <body>
          <div class="container">
            <h1>🤖 Agent Access Portal</h1>
            <p>Subdomain: <span class="subdomain">${subdomainHash}.aglit.ai</span></p>
            <p>Status: <span class="status">Active</span></p>
            <p>This subdomain is registered and active. Agent access is available through this endpoint.</p>
            <p><em>Registered on: ${new Date(registration.registeredAt).toLocaleDateString()}</em></p>
          </div>
        </body>
      </html>
    `;

    return c.html(html);
  } catch (error) {
    console.error('Subdomain lookup error:', error);
    return c.json(
      {
        error: 'Failed to verify subdomain',
        subdomainHash,
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// 404 handler
app.notFound(c => {
  return c.json(
    {
      error: 'Not found',
      path: c.req.path,
      method: c.req.method,
    },
    404
  );
});

// Error handler
app.onError((err, c) => {
  console.error('Hono error:', err);
  return c.json(
    {
      error: 'Internal Server Error',
      message: err.message,
    },
    500
  );
});

export default app;
