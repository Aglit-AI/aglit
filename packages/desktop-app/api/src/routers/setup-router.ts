import { Request, Response, Router } from 'express';
import { spawn } from 'child_process';
import { container } from 'tsyringe';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  ProviderDescriptor,
  normalizeProviderId,
} from '../services/tool/tool-provider-types';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { ThirdPartyMcpToolsProviderService } from '../services/tool/third-party-mcp-tools-provider-service';

export interface SetupRouterConfig {
  enableSetupAPI?: boolean;
}

// System dependencies management
function resolveInstallerScript(scriptName: string): string | null {
  const dir = __dirname;
  const candidates = [
    // Runtime/dist paths (for built/packaged application)
    path.resolve(dir, '../../scripts', scriptName),
    path.resolve(dir, '../../../scripts', scriptName),
    path.resolve(dir, '../../../../scripts', scriptName),
    path.resolve(dir, '../scripts', scriptName),
    // Development paths
    path.resolve(process.cwd(), 'scripts', scriptName),
    path.resolve(process.cwd(), '../../../scripts', scriptName),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

async function checkSystemDependency(name: string, checkCommand: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('sh', ['-c', checkCommand], { stdio: 'ignore' });
    child.on('close', (code) => {
      resolve(code === 0);
    });
    child.on('error', () => {
      resolve(false);
    });
  });
}

interface SystemDependency {
  id: string;
  name: string;
  description: string;
  checkCommand: string;
  installerScript: string;
  required: boolean;
  isInstalled: boolean;
  installerAvailable: boolean;
}

async function getSystemDependenciesStatus(): Promise<SystemDependency[]> {
  const dependencies = [
    {
      id: 'python',
      name: 'Python 3.8+',
      description: 'Required for speech-to-text and AI features',
      checkCommand: 'python3 --version || python --version',
      installerScript: 'install-python.js',
      required: true,
    },
    {
      id: 'ffmpeg',
      name: 'FFmpeg',
      description: 'Required for audio processing in speech-to-text',
      checkCommand: 'ffmpeg -version',
      installerScript: 'install-ffmpeg.js',
      required: false,
    },
    {
      id: 'hammerspoon',
      name: 'Hammerspoon',
      description: 'Desktop automation helper used for reliable typing and clicking',
      checkCommand: 'hs -c "return \"ok\""',
      installerScript: 'install-hammerspoon.js',
      required: false,
    },
    {
      id: 'whisper',
      name: 'OpenAI Whisper',
      description: 'Speech-to-text transcription',
      checkCommand: `"${path.join(os.homedir(), '.aglit-ai', 'python-venvs', 'whisper', 'bin', 'python3')}" -c "import whisper" 2>/dev/null`,
      installerScript: 'install-whisper.js',
      required: false,
    },
    {
      id: 'cloudflared',
      name: 'Cloudflared',
      description: 'TryCloudflare tunnel support',
      checkCommand: 'cloudflared --version',
      installerScript: 'install-cloudflared.js',
      required: false,
    },
  ];

  const results = await Promise.allSettled(
    dependencies.map(async (dep) => ({
      ...dep,
      isInstalled: await checkSystemDependency(dep.id, dep.checkCommand),
      installerAvailable: resolveInstallerScript(dep.installerScript) !== null,
    }))
  );

  return results.map((result) => {
    if (result.status === 'fulfilled') {
      return result.value;
    } else {
      return { 
        id: 'unknown', 
        name: 'Unknown', 
        description: 'Failed to check', 
        checkCommand: '',
        installerScript: '',
        isInstalled: false, 
        installerAvailable: false, 
        required: false 
      };
    }
  });
}

export function createSetupRouter(_config: SetupRouterConfig = {}) {
  const router = Router();

  let toolsProviderService: ToolsProviderService;
  let thirdPartyService: ThirdPartyMcpToolsProviderService;

  router.use((_, res, next) => {
    try {
      if (!toolsProviderService) {
        toolsProviderService = container.resolve('ToolsProviderService') as ToolsProviderService;
      }
      if (!thirdPartyService) {
        thirdPartyService = container.resolve(ThirdPartyMcpToolsProviderService);
      }
      next();
    } catch (error) {
      console.error('Setup router dependency initialization failed:', error);
      res.status(500).json({ success: false, error: 'Setup service not available' });
    }
  });

  // System dependencies routes
  router.get('/dependencies', async (_req: Request, res: Response) => {
    try {
      const dependencies = await getSystemDependenciesStatus();
      const installedCount = dependencies.filter(d => d.isInstalled).length;
      const requiredCount = dependencies.filter(d => d.required).length;
      const requiredInstalledCount = dependencies.filter(d => d.required && d.isInstalled).length;

      res.json({
        success: true,
        data: {
          dependencies,
          summary: {
            total: dependencies.length,
            installed: installedCount,
            required: requiredCount,
            requiredInstalled: requiredInstalledCount,
            allRequiredInstalled: requiredInstalledCount === requiredCount,
          },
        },
      });
    } catch (error) {
      console.error('Failed to get system dependencies status:', error);
      res.status(500).json({ success: false, error: 'Failed to check system dependencies' });
    }
  });

  router.post('/dependencies/:dependencyId/install', async (req: Request, res: Response) => {
    try {
      const { dependencyId } = req.params;
      const dependencies = await getSystemDependenciesStatus();
      const dependency = dependencies.find(d => d.id === dependencyId);

      if (!dependency) {
        res.status(404).json({ success: false, error: `Dependency '${dependencyId}' not found` });
        return;
      }

      if (!dependency.installerAvailable) {
        res.status(400).json({ 
          success: false, 
          error: `Installer for '${dependencyId}' is not available` 
        });
        return;
      }

      const installerPath = resolveInstallerScript(dependency.installerScript);
      if (!installerPath) {
        res.status(500).json({ 
          success: false, 
          error: `Installer script not found for '${dependencyId}'` 
        });
        return;
      }

      console.log(`🚀 Installing ${dependency.name} using ${installerPath}`);

      // Run installer in background
      const child = spawn('node', [installerPath], {
        stdio: 'pipe',
        detached: false,
      });

      let output = '';
      let errorOutput = '';

      child.stdout?.on('data', (data) => {
        output += data.toString();
      });

      child.stderr?.on('data', (data) => {
        errorOutput += data.toString();
      });

      child.on('close', async (code) => {
        if (code === 0) {
          console.log(`✅ ${dependency.name} installation completed successfully`);
          // Re-check installation status
          const isNowInstalled = await checkSystemDependency(dependency.id, dependency.checkCommand);
          console.log(`📋 ${dependency.name} installation verified: ${isNowInstalled}`);
        } else {
          console.error(`❌ ${dependency.name} installation failed with code ${code}`);
          console.error('Error output:', errorOutput);
        }
      });

      // Don't wait for completion, return immediately
      res.json({
        success: true,
        data: {
          message: `Installation of ${dependency.name} started`,
          dependencyId,
          installerPath,
        },
      });
    } catch (error) {
      console.error(`Failed to install dependency ${req.params.dependencyId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to start installation' });
    }
  });

  function buildSummary(descriptors: ProviderDescriptor[], thirdPartyConfigs: any[]) {
    const configMap = new Map<string, any>();
    thirdPartyConfigs.forEach(provider => {
      configMap.set(normalizeProviderId(provider.id), provider);
    });

    const providers = descriptors.map(descriptor => {
      if (descriptor.type === 'third-party') {
        const providerConfig = configMap.get(descriptor.id);
        const status = providerConfig?.status ?? 'disconnected';
        const isConnected = status === 'connected';
        return {
          providerId: descriptor.id,
          providerName: descriptor.displayName,
          type: descriptor.type,
          requiresAuth: true,
          status: {
            isConfigured: isConnected,
            isAuthenticated: isConnected,
            lastChecked: providerConfig?.updatedAt ? new Date(providerConfig.updatedAt) : new Date(),
            details: {
              status,
              url: providerConfig?.url,
              connectionType: providerConfig?.connectionType,
            },
          },
        };
      }

      return {
        providerId: descriptor.id,
        providerName: descriptor.displayName,
        type: descriptor.type,
        requiresAuth: descriptor.requiresAuth ?? false,
        status: {
          isConfigured: true,
          isAuthenticated: true,
          lastChecked: new Date(),
          details: {
            status: 'Available',
          },
        },
      };
    });

    const configuredProviders = providers.filter(p => p.status.isConfigured).length;
    const authenticatedProviders = providers.filter(p => p.status.isAuthenticated).length;

    return {
      totalProviders: providers.length,
      configuredProviders,
      authenticatedProviders,
      failedProviders: providers.filter(p => p.status.details.status === 'error').length,
      lastChecked: new Date(),
      providers,
    };
  }

  async function getDescriptors(): Promise<ProviderDescriptor[]> {
    return toolsProviderService.listProviders();
  }

  router.get('/providers', async (_req: Request, res: Response) => {
    try {
      const [descriptors, thirdPartyConfigs] = await Promise.all([
        getDescriptors(),
        thirdPartyService.listProviders(),
      ]);

      const summary = buildSummary(descriptors, thirdPartyConfigs);
      res.json({ success: true, data: summary });
    } catch (error) {
      console.error('Failed to get provider setup status:', error);
      res.status(500).json({ success: false, error: 'Failed to retrieve provider setup status' });
    }
  });

  router.get('/providers/available', async (_req: Request, res: Response) => {
    try {
      const descriptors = await getDescriptors();
      res.json({
        success: true,
        data: {
          providers: descriptors.map(descriptor => ({
            id: descriptor.id,
            name: descriptor.displayName,
            type: descriptor.type,
            requiresAuth: descriptor.requiresAuth ?? false,
          })),
          total: descriptors.length,
        },
      });
    } catch (error) {
      console.error('Failed to get available providers:', error);
      res.status(500).json({ success: false, error: 'Failed to retrieve available providers' });
    }
  });

  router.get('/providers/:providerId', async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const descriptors = await getDescriptors();
      const descriptor = descriptors.find(d => d.id === normalizeProviderId(providerId));

      if (!descriptor) {
        res.status(404).json({ success: false, error: `Provider '${providerId}' not found` });
        return;
      }

      const thirdPartyConfigs = await thirdPartyService.listProviders();
      const summary = buildSummary([descriptor], thirdPartyConfigs);
      res.json({ success: true, data: summary.providers[0] });
    } catch (error) {
      console.error(`Failed to get setup status for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to retrieve provider setup status' });
    }
  });

  router.post('/providers/:providerId/initiate', async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const result = await toolsProviderService.initiateOAuth(providerId);
      res.json({ success: true, data: result });
    } catch (error) {
      console.error(`Failed to initiate setup for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to initiate provider setup' });
    }
  });

  router.post('/providers/:providerId/complete', async (req: Request, res: Response) => {
    try {
      const { code, state } = req.body;
      if (typeof code !== 'string' || typeof state !== 'string') {
        res.status(400).json({ success: false, error: 'code and state are required' });
        return;
      }

      const result = await toolsProviderService.completeOAuth(code, state);
      res.json({ success: true, data: result });
    } catch (error) {
      console.error(`Failed to complete setup for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to complete provider setup' });
    }
  });

  router.post('/providers/:providerId/reset', async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      await toolsProviderService.removeProvider(providerId);
      res.json({ success: true });
    } catch (error) {
      console.error(`Failed to reset setup for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to reset provider setup' });
    }
  });

  router.get('/providers/:providerId/wizard', async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const descriptor = (await getDescriptors()).find(d => d.id === normalizeProviderId(providerId));
      if (!descriptor) {
        res.status(404).json({ success: false, error: `Provider '${providerId}' not found` });
        return;
      }

      res.json({
        success: true,
        data: {
          providerId: descriptor.id,
          steps: [
            { id: 'authorize', title: 'Authorize Provider', description: 'Connect your account to enable tools.' },
            { id: 'verify', title: 'Verify Connection', description: 'Confirm the provider is reachable.' },
          ],
        },
      });
    } catch (error) {
      console.error(`Failed to get setup wizard for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to retrieve setup wizard flow' });
    }
  });

  router.post('/providers/:providerId/wizard/:stepId/validate', async (_req: Request, res: Response) => {
    res.json({ success: true, data: { isValid: true } });
  });

  router.post('/providers/:providerId/guided-instructions', async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const descriptor = (await getDescriptors()).find(d => d.id === normalizeProviderId(providerId));
      if (!descriptor) {
        res.status(404).json({ success: false, error: `Provider '${providerId}' not found` });
        return;
      }

      res.json({
        success: true,
        data: {
          instructions: `Connect ${descriptor.displayName} by authorizing the integration and verifying access.`,
          context: req.body || {},
        },
      });
    } catch (error) {
      console.error(`Failed to generate guided instructions for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to generate guided instructions' });
    }
  });

  return router;
}
