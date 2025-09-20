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
      ipcChannel: 'listVMs'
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
      ipcChannel: 'createVM'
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
      ipcChannel: 'getVM'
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
      ipcChannel: 'deleteVM'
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
      ipcChannel: 'startVM'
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
      ipcChannel: 'stopVM'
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
      ipcChannel: 'pauseVM'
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
      ipcChannel: 'resumeVM'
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
      ipcChannel: 'resetVM'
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
      ipcChannel: 'getVMStatus'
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
      ipcChannel: 'listSnapshots'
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
      ipcChannel: 'takeSnapshot'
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
      ipcChannel: 'restoreSnapshot'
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
      ipcChannel: 'deleteSnapshot'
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
      ipcChannel: 'deployAgentToVM'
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
      ipcChannel: 'executeInGuest'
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
      ipcChannel: 'copyToGuest'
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
      ipcChannel: 'copyFromGuest'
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
      ipcChannel: 'listVMProfiles'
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
      ipcChannel: 'createVMProfile'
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
      ipcChannel: 'getVMProfile'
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
      ipcChannel: 'updateVMProfile'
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
      ipcChannel: 'deleteVMProfile'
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
      ipcChannel: 'getVMProfileTemplates'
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
      ipcChannel: 'cloneVMProfile'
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
      ipcChannel: 'searchVMProfiles'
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
      ipcChannel: 'getVirtualBoxStatus'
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
      ipcChannel: 'installVirtualBox'
    }
  ]);

  return baseRouter.getRouter();
}