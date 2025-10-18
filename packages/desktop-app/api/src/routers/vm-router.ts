import { Router } from 'express';
import { container } from 'tsyringe';
import { VMService } from '../services/vm-service.js';
import { VMProfileService } from '../services/vm-profile-service.js';
import { VirtualBoxInstaller } from '../services/virtualbox-installer.js';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router.js';

interface VMRouterDependencies {
  vmService: VMService;
  vmProfileService: VMProfileService;
}

function createVMRouterDependencies(): VMRouterDependencies {
  return {
    vmService: container.resolve(VMService),
    vmProfileService: container.resolve(VMProfileService),
  };
}

export function createVMRouter(deps?: VMRouterDependencies, config?: BaseRouterConfig) {
  const { vmService, vmProfileService } = deps || createVMRouterDependencies();
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'vms'
  });

  // VM Instance Management
  baseRouter.registerRoutes([
    {
      path: '/',
      method: 'GET',
      handler: async (req, res) => {
        try {
          const running = req.query.running === 'true';
          const vms = await vmService.listVMs(running);
          res.json({ success: true, data: vms });
        } catch (error: any) {
          // If UTM is not installed, return empty list instead of error
          if (error.message?.includes('utmctl') || error.message?.includes('UTM.app')) {
            res.json({ success: true, data: [] });
          } else {
            res.status(500).json({ success: false, error: error.message });
          }
        }
      },
    },
    {
      path: '/',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { profileId } = req.body;

          if (!profileId) {
            return res.status(400).json({ success: false, error: 'Profile ID is required' });
          }

          // Check if UTM is installed, auto-install if needed
          const installStatus = await VirtualBoxInstaller.checkInstallationStatus();
          if (!installStatus.isInstalled && installStatus.canAutoInstall) {
            console.log('🔄 UTM not found, installing automatically during VM creation...');

            const installResult = await VirtualBoxInstaller.installVirtualBox((progress) => {
              console.log(`[UTM Install] ${progress.stage}: ${progress.message}`);
            });

            if (!installResult.success) {
              return res.status(500).json({
                success: false,
                error: `Failed to install VM runtime: ${installResult.error}`,
                installationRequired: true
              });
            }

            console.log('✅ UTM installed successfully, proceeding with VM creation');
          } else if (!installStatus.isInstalled && !installStatus.canAutoInstall) {
            return res.status(500).json({
              success: false,
              error: 'VM runtime (UTM) is required but cannot be installed automatically. Please install UTM manually and try again.',
              installationRequired: true,
              downloadUrl: installStatus.downloadUrl
            });
          }

          const profile = await vmProfileService.getProfile(profileId);
          const vmInstance = await vmService.createVM(profile);

          res.json({ success: true, data: vmInstance });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:vmId',
      method: 'GET',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          const vmInfo = await vmService.showVMInfo(vmId);
          res.json({ success: true, data: vmInfo });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:vmId',
      method: 'DELETE',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          const deleteFiles = req.query.deleteFiles !== 'false';
          await vmService.deleteVM(vmId, deleteFiles);
          res.json({ success: true, message: 'VM deleted successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },

    // VM Power Management
    {
      path: '/:vmId/start',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          const { type = 'headless' } = req.body;

          // Check if UTM is installed, auto-install if needed
          const installStatus = await VirtualBoxInstaller.checkInstallationStatus();
          if (!installStatus.isInstalled && installStatus.canAutoInstall) {
            console.log('🔄 UTM not found, installing automatically during VM start...');

            const installResult = await VirtualBoxInstaller.installVirtualBox((progress) => {
              console.log(`[UTM Install] ${progress.stage}: ${progress.message}`);
            });

            if (!installResult.success) {
              return res.status(500).json({
                success: false,
                error: `Failed to install VM runtime: ${installResult.error}`,
                installationRequired: true
              });
            }

            console.log('✅ UTM installed successfully, proceeding with VM start');
          } else if (!installStatus.isInstalled && !installStatus.canAutoInstall) {
            return res.status(500).json({
              success: false,
              error: 'VM runtime (UTM) is required but cannot be installed automatically. Please install UTM manually and try again.',
              installationRequired: true,
              downloadUrl: installStatus.downloadUrl
            });
          }

          await vmService.startVM(vmId, type);
          res.json({ success: true, message: 'VM started successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:vmId/stop',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          const { method = 'acpipowerbutton' } = req.body;
          await vmService.stopVM(vmId, method);
          res.json({ success: true, message: 'VM stopped successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:vmId/pause',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          await vmService.pauseVM(vmId);
          res.json({ success: true, message: 'VM paused successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:vmId/resume',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          await vmService.resumeVM(vmId);
          res.json({ success: true, message: 'VM resumed successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:vmId/reset',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          await vmService.resetVM(vmId);
          res.json({ success: true, message: 'VM reset successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:vmId/status',
      method: 'GET',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          const status = await vmService.getVMStatus(vmId);
          res.json({ success: true, data: status });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },

    // Snapshot Management
    {
      path: '/:vmId/snapshots',
      method: 'GET',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          const snapshots = await vmService.listSnapshots(vmId);
          res.json({ success: true, data: snapshots });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:vmId/snapshots',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          const { name, description } = req.body;

          if (!name) {
            return res.status(400).json({ success: false, error: 'Snapshot name is required' });
          }

          await vmService.takeSnapshot(vmId, name, description);
          res.json({ success: true, message: 'Snapshot created successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:vmId/snapshots/:snapshotName/restore',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { vmId, snapshotName } = req.params;
          await vmService.restoreSnapshot(vmId, snapshotName);
          res.json({ success: true, message: 'Snapshot restored successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:vmId/snapshots/:snapshotName',
      method: 'DELETE',
      handler: async (req, res) => {
        try {
          const { vmId, snapshotName } = req.params;
          await vmService.deleteSnapshot(vmId, snapshotName);
          res.json({ success: true, message: 'Snapshot deleted successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },

    // Launch in VM - Complete flow
    {
      path: '/launch',
      method: 'POST',
      handler: async (req, res) => {
        try {
          console.log('[VM Launch] Starting VM launch flow...');

          // Step 1: Get or create dedicated VM (opens UTM for manual creation)
          const vm = await vmService.getOrCreateDedicatedVM();
          console.log(`[VM Launch] VM status: ${vm.status}, ID: ${vm.id}`);

          // Check if the VM actually exists in UTM
          const vms = await vmService.listVMs();
          console.log(`[VM Launch] Found ${vms.length} VMs in UTM`);
          const refreshedVM = vms.find(v => v.name === vm.name);

          if (!refreshedVM && vm.status === 'needs-creation') {
            console.log('[VM Launch] VM needs manual creation');
            // VM needs manual creation with proper instructions
            return res.json({
              success: false,
              needsSetup: true,
              instructions: [
                'Click the + button',
                'Select "Virtualize" (NOT Emulate - this ensures ARM64 on M1)',
                'Select "macOS 12+"',
                'Select "Download the latest macOS"',
                'Set Name: aglit-ai',
                'Set RAM: 4GB, CPU: 2 cores, Storage: 64GB',
                'Click Save',
                'Wait for macOS to download',
                'Then click "Launch in VM" again'
              ],
              message: `Please create VM "${vm.name}" in UTM (make sure to select Virtualize for ARM64)`,
              data: {
                vmId: vm.id,
                vmName: vm.name,
                status: 'needs-creation'
              }
            });
          }

          // Step 3: Start the VM if not running
          const vmToStart = refreshedVM || vm;
          if (vmToStart.status !== 'running') {
            console.log('[VM Launch] Starting VM...');
            await vmService.startVM(vmToStart.id, 'headless');
          }

          console.log('[VM Launch] VM launched successfully');
          return res.json({
            success: true,
            message: 'VM launched successfully',
            data: {
              vmId: vmToStart.id,
              vmName: vmToStart.name,
              status: 'running'
            }
          });

          // Note: The client should close the app after receiving this response
        } catch (error: any) {
          console.error('[VM Launch] Failed:', error);
          console.error('[VM Launch] Error stack:', error.stack);
          return res.status(500).json({
            success: false,
            error: error.message || 'Failed to launch VM',
            details: error.stack
          });
        }
      },
    },
    // VM Setup with Bundled App
    {
      path: '/:vmId/setup-bundled-app',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          const { vmIP, username, password, osType = 'macos' } = req.body;

          if (!vmIP || !username) {
            return res.status(400).json({
              success: false,
              error: 'VM IP address and username are required'
            });
          }

          await vmService.setupVMWithBundledApp(vmId, vmIP, username, password, osType);
          res.json({
            success: true,
            message: 'VM setup complete with bundled app and autostart configured'
          });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/bundled-app/check',
      method: 'GET',
      handler: async (req, res) => {
        try {
          const bundledApp = await vmService.findLatestBundledApp();
          res.json({
            success: true,
            data: {
              found: bundledApp !== null,
              path: bundledApp
            }
          });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },

    // Agent Management
    {
      path: '/:vmId/agents/:agentId',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { vmId, agentId } = req.params;
          const { username, password } = req.body;

          if (!username || !password) {
            return res.status(400).json({
              success: false,
              error: 'Guest username and password are required'
            });
          }

          await vmService.deployAgentToVM(agentId, vmId, username, password);
          res.json({ success: true, message: 'Agent deployed to VM successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },

    // Guest Control
    {
      path: '/:vmId/execute',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          const { username, password, command, args = [] } = req.body;

          if (!username || !password || !command) {
            return res.status(400).json({
              success: false,
              error: 'Username, password, and command are required'
            });
          }

          const output = await vmService.executeInGuest(vmId, username, password, command, args);
          res.json({ success: true, data: { output } });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:vmId/copy-to-guest',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          const { username, password, hostPath, guestPath } = req.body;

          if (!username || !password || !hostPath || !guestPath) {
            return res.status(400).json({
              success: false,
              error: 'Username, password, hostPath, and guestPath are required'
            });
          }

          await vmService.copyToGuest(vmId, username, password, hostPath, guestPath);
          res.json({ success: true, message: 'File copied to guest successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:vmId/copy-from-guest',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { vmId } = req.params;
          const { username, password, guestPath, hostPath } = req.body;

          if (!username || !password || !guestPath || !hostPath) {
            return res.status(400).json({
              success: false,
              error: 'Username, password, guestPath, and hostPath are required'
            });
          }

          await vmService.copyFromGuest(vmId, username, password, guestPath, hostPath);
          res.json({ success: true, message: 'File copied from guest successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    }
  ]);

  return baseRouter.getRouter();
}

// VM Profile Management Router
export function createVMProfileRouter(deps?: VMRouterDependencies, config?: BaseRouterConfig) {
  const { vmProfileService } = deps || createVMRouterDependencies();
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'vm-profiles'
  });

  baseRouter.registerRoutes([
    {
      path: '/',
      method: 'GET',
      handler: async (req, res) => {
        try {
          const profiles = await vmProfileService.listProfiles();
          res.json({ success: true, data: profiles });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const profileData = req.body;

          // Validate profile
          const validationErrors = await vmProfileService.validateProfile(profileData);
          if (validationErrors.length > 0) {
            return res.status(400).json({
              success: false,
              error: 'Validation failed',
              details: validationErrors
            });
          }

          const profileId = await vmProfileService.createProfile(profileData);
          const profile = await vmProfileService.getProfile(profileId);

          res.json({ success: true, data: profile });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:profileId',
      method: 'GET',
      handler: async (req, res) => {
        try {
          const { profileId } = req.params;
          const profile = await vmProfileService.getProfile(profileId);
          res.json({ success: true, data: profile });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:profileId',
      method: 'PUT',
      handler: async (req, res) => {
        try {
          const { profileId } = req.params;
          const updates = req.body;

          await vmProfileService.updateProfile(profileId, updates);
          const profile = await vmProfileService.getProfile(profileId);

          res.json({ success: true, data: profile });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:profileId',
      method: 'DELETE',
      handler: async (req, res) => {
        try {
          const { profileId } = req.params;
          await vmProfileService.deleteProfile(profileId);
          res.json({ success: true, message: 'Profile deleted successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/templates',
      method: 'GET',
      handler: async (req, res) => {
        try {
          const templates = await vmProfileService.getDefaultProfiles();
          res.json({ success: true, data: templates });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/:profileId/clone',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const { profileId } = req.params;
          const { name } = req.body;

          if (!name) {
            return res.status(400).json({ success: false, error: 'New profile name is required' });
          }

          const newProfileId = await vmProfileService.cloneProfile(profileId, name);
          const profile = await vmProfileService.getProfile(newProfileId);

          res.json({ success: true, data: profile });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/search',
      method: 'GET',
      handler: async (req, res) => {
        try {
          const { q: query } = req.query;

          if (!query || typeof query !== 'string') {
            return res.status(400).json({ success: false, error: 'Search query is required' });
          }

          const profiles = await vmProfileService.searchProfiles(query);
          res.json({ success: true, data: profiles });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    }
  ]);

  return baseRouter.getRouter();
}

// VirtualBox Installation Router
export function createVMInstallationRouter(config?: BaseRouterConfig) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'vm-installation'
  });

  baseRouter.registerRoutes([
    {
      path: '/status',
      method: 'GET',
      handler: async (req, res) => {
        try {
          const status = await VirtualBoxInstaller.checkInstallationStatus();
          res.json({ success: true, data: status });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
    {
      path: '/install',
      method: 'POST',
      handler: async (req, res) => {
        try {
          // Check if already installed
          const status = await VirtualBoxInstaller.checkInstallationStatus();
          if (status.isInstalled) {
            return res.json({
              success: true,
              message: `VirtualBox ${status.version} is already installed`,
              alreadyInstalled: true
            });
          }

          // Check if auto-installation is supported
          if (!status.canAutoInstall) {
            return res.status(400).json({
              success: false,
              error: 'Auto-installation not supported on this platform',
              manualInstallRequired: true,
              downloadUrl: status.downloadUrl
            });
          }

          // Set up SSE response for progress updates
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': 'Cache-Control'
          });

          // Install with progress updates
          const result = await VirtualBoxInstaller.installVirtualBox((progress) => {
            res.write(`data: ${JSON.stringify(progress)}\n\n`);
          });

          // Send final result
          res.write(`data: ${JSON.stringify({
            stage: result.success ? 'complete' : 'error',
            message: result.success ? 'Installation completed successfully' : 'Installation failed',
            error: result.error,
            success: result.success
          })}\n\n`);

          res.end();
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    }
  ]);

  return baseRouter.getRouter();
}