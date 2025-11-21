import { Router } from 'express';
import { container } from 'tsyringe';
import { VMService } from '../services/vm-service.js';
import { VMProfileService } from '../services/vm-profile-service.js';
import { VirtualBoxInstaller } from '../services/virtualbox-installer.js';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router.js';
import type { VMInstance } from '@aglit-ai/types';

interface VMRouterDependencies {
  vmService: VMService;
  vmProfileService: VMProfileService;
}

type VMOSType = 'mac' | 'windows' | 'linux';
const VM_NAME_BY_OS: Record<VMOSType, string> = {
  mac: 'aglit-ai-mac',
  windows: 'aglit-ai-windows',
  linux: 'aglit-ai-linux',
};

function createVMRouterDependencies(): VMRouterDependencies {
  return {
    vmService: container.resolve(VMService),
    vmProfileService: container.resolve(VMProfileService),
  };
}

export function createVMRouter(deps?: VMRouterDependencies, config?: BaseRouterConfig) {
  const { vmService, vmProfileService } = deps || createVMRouterDependencies();
  const { vmProxyDefault, ...restConfig } = config ?? {};
  const baseRouter = new BaseRouter({
    ...restConfig,
    prefix: 'vms',
    vmProxyDefault: vmProxyDefault ?? false,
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
      path: '/macos/sync',
      method: 'POST',
      handler: async (req, res) => {
        try {
          const requestedVmName =
            typeof req.body?.vmName === 'string' && req.body.vmName.trim().length > 0
              ? req.body.vmName.trim()
              : undefined;
          const macVmName = requestedVmName ?? VM_NAME_BY_OS.mac;
          const distribution = await vmService.prepareDistributionArtifacts();
          const message = distribution
            ? distribution.bundleCopied
              ? 'Latest packaged build and user data copied to the shared folder.'
              : 'User data synced to the shared folder. No packaged desktop bundle was found; run `pnpm run package` to generate it if needed.'
            : 'No packaged build or user data found to sync. Add assets to ~/.aglit-ai or run `pnpm run package`, then try again.';
          let sharedFolderConfigured = false;
          let vmFound = false;
          let poweredOn = false;
          let vmInstance: VMInstance | null = null;
          const shouldPowerOn = req.body?.powerOn !== false;

          try {
            vmInstance = await vmService.findVMByName(macVmName);
            if (vmInstance) {
              vmFound = true;
              await vmService.setupSharedFolder(vmInstance.id);
              sharedFolderConfigured = true;
            } else {
              console.info(
                '[VM Sync] Dedicated VM not found; bringing UTM to the front for manual setup.'
              );
              try {
                await vmService.openUTMApp();
              } catch (openError) {
                console.warn('[VM Sync] Unable to launch UTM automatically:', openError);
              }
            }
          } catch (syncError) {
            console.warn('[VM Sync] Unable to configure shared folder automatically:', syncError);
          }

          if (vmInstance && shouldPowerOn) {
            try {
              await vmService.startVM(vmInstance.id, 'gui');
              poweredOn = true;
            } catch (startError) {
              console.warn(
                '[VM Sync] Unable to restart VM after configuring shared folder:',
                startError
              );
            }
          }

          return res.json({
            success: true,
            message,
            data: {
              vmName: macVmName,
              hostPath: distribution?.path ?? null,
              sharedFolderConfigured,
              vmFound,
              bundleCopied: distribution?.bundleCopied ?? false,
              userDataCopied: distribution?.userDataCopied ?? false,
              poweredOn,
              attemptedPowerOn: shouldPowerOn && !!vmInstance,
            },
          });
        } catch (error: any) {
          console.error('[VM Sync] Failed to prepare artifacts:', error);
          return res.status(500).json({
            success: false,
            error: error.message || 'Failed to sync artifacts',
          });
        }
      },
    },
    {
      path: '/open',
      method: 'POST',
      handler: async (_req, res) => {
        try {
          await vmService.openUTMApp();
          return res.json({ success: true });
        } catch (error: any) {
          return res.status(500).json({
            success: false,
            error: error?.message || 'Failed to open UTM',
          });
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

            const installResult = await VirtualBoxInstaller.installVirtualBox(progress => {
              console.log(`[UTM Install] ${progress.stage}: ${progress.message}`);
            });

            if (!installResult.success) {
              return res.status(500).json({
                success: false,
                error: `Failed to install VM runtime: ${installResult.error}`,
                installationRequired: true,
              });
            }

            console.log('✅ UTM installed successfully, proceeding with VM creation');
          } else if (!installStatus.isInstalled && !installStatus.canAutoInstall) {
            return res.status(500).json({
              success: false,
              error:
                'VM runtime (UTM) is required but cannot be installed automatically. Please install UTM manually and try again.',
              installationRequired: true,
              downloadUrl: installStatus.downloadUrl,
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

            const installResult = await VirtualBoxInstaller.installVirtualBox(progress => {
              console.log(`[UTM Install] ${progress.stage}: ${progress.message}`);
            });

            if (!installResult.success) {
              return res.status(500).json({
                success: false,
                error: `Failed to install VM runtime: ${installResult.error}`,
                installationRequired: true,
              });
            }

            console.log('✅ UTM installed successfully, proceeding with VM start');
          } else if (!installStatus.isInstalled && !installStatus.canAutoInstall) {
            return res.status(500).json({
              success: false,
              error:
                'VM runtime (UTM) is required but cannot be installed automatically. Please install UTM manually and try again.',
              installationRequired: true,
              downloadUrl: installStatus.downloadUrl,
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
          const hostArch = process.arch;
          const isAppleSilicon = hostArch === 'arm64';
          const isoLabel = isAppleSilicon ? 'ARM64 (Apple Silicon)' : 'x86_64 (Intel)';

          const supportedOsTypes: readonly VMOSType[] = ['mac', 'windows', 'linux'];
          const requestedOsRaw =
            typeof req.body?.osType === 'string' ? req.body.osType.toLowerCase() : 'mac';

          if (!supportedOsTypes.includes(requestedOsRaw as VMOSType)) {
            return res.status(400).json({
              success: false,
              error: `Unsupported OS type: ${req.body?.osType}`,
            });
          }

          const osType = requestedOsRaw as VMOSType;
          const osLabels: Record<VMOSType, string> = {
            mac: 'macOS',
            windows: 'Windows',
            linux: 'Linux',
          };
          const macVmName = VM_NAME_BY_OS.mac;
          const virtualizationMode = isAppleSilicon ? 'Virtualize' : 'Emulate';
          const windowsTemplateHint = isAppleSilicon ? '"Windows"' : '"PC"';
          const linuxTemplateHint = isAppleSilicon ? '"Linux"' : '"Other" -> "Linux"';

          let sharedFolderInfo: Awaited<ReturnType<VMService['prepareDistributionArtifacts']>> =
            null;
          let sharedFolderPath: string | null = null;
          try {
            sharedFolderInfo = await vmService.prepareDistributionArtifacts();
            sharedFolderPath = sharedFolderInfo?.path ?? null;
          } catch (prepError) {
            console.warn('[VM Launch] Failed to prepare distribution artifacts:', prepError);
          }

          const sharedFolderInstruction = sharedFolderPath
            ? sharedFolderInfo?.bundleCopied
              ? 'The latest Aglit builds are copied to ~/.aglit-ai/vm-distribution on the host and appear in the VM at ~/aglit-ai via the "aglit-ai" shared folder.'
              : 'User data has been copied to ~/.aglit-ai/vm-distribution on the host. Install a packaged desktop bundle with `pnpm run package` if you need it inside the VM.'
            : undefined;

          const instructionsFor = (target: VMOSType): string[] => {
            const targetName = VM_NAME_BY_OS[target];
            const steps: string[] = [];

            if (target === 'mac') {
              steps.push(
                `If "${targetName}" is missing, click the "+" button in UTM and choose "Virtualize → macOS" to create it using the latest macOS Recovery download.`,
                'On Apple Silicon Macs, ensure virtualization is enabled under System Settings → Privacy & Security → Developer Tools (toggle “Allow virtualization” on).',
                `Select the new "${targetName}" VM in UTM.`,
                'Click Play to boot into macOS Recovery and follow the installer prompts.',
                'Once macOS finishes installing and reaches the desktop, return to Aglit, press “Sync Files” to copy the latest build, then press “Launch in VM” again.'
              );
            } else if (target === 'windows') {
              steps.push(
                `In UTM, delete any existing "${targetName}" VM so you can recreate it cleanly.`,
                `Click the "+" button and choose "${virtualizationMode}" -> ${windowsTemplateHint}.`,
                isAppleSilicon
                  ? `Use a Windows ${isoLabel} ISO when prompted and keep the default CPU and memory settings.`
                  : `Attach a Windows ${isoLabel} ISO, keep the default CPU/memory configuration, and enable hardware virtualization if prompted.`,
                `Name the VM "${targetName}" so Aglit can detect it automatically.`,
                'After Windows finishes installing and you reach the desktop, run "Launch in VM" again.'
              );
            } else {
              steps.push(
                `In UTM, delete any existing "${targetName}" VM so you can recreate it cleanly.`,
                `Click the "+" button and choose "${virtualizationMode}" -> ${linuxTemplateHint}.`,
                isAppleSilicon
                  ? `Select a Linux ${isoLabel} ISO (for example Ubuntu 22.04) and allocate at least 2 CPUs and 4 GB of RAM.`
                  : `Attach a Linux ${isoLabel} ISO (for example Ubuntu 22.04), keep the default CPU/memory settings, and enable hardware virtualization if prompted.`,
                `Name the VM "${targetName}" so Aglit can detect it automatically.`,
                'Once the Linux setup completes and you can log in, return here and press "Launch in VM" again.'
              );
            }

            if (sharedFolderInstruction) {
              steps.push(sharedFolderInstruction);
            }

            return steps;
          };

          const sharedFolderValue = sharedFolderPath ?? undefined;

          console.log(`[VM Launch] Starting VM launch flow for ${osLabels[osType]}...`);

          if (osType === 'mac') {
            if (!isAppleSilicon) {
              return res.json({
                success: false,
                needsSetup: true,
                message:
                  'macOS virtual machines require an Apple Silicon (ARM64) Mac. Please choose Windows or Linux, or run this on an Apple Silicon host.',
                instructions: instructionsFor(osType),
                data: {
                  vmName: macVmName,
                  status: 'unsupported-host',
                },
                osType,
                sharedFolderPath: sharedFolderValue,
              });
            }

            const virtualizationSupported = await vmService.isMacVirtualizationSupported();
            if (!virtualizationSupported) {
              console.warn(
                '[VM Launch] macOS hypervisor support check failed (hv_support=0 or unavailable)'
              );
              return res.json({
                success: false,
                needsSetup: true,
                message:
                  'macOS virtualization is currently disabled on this Mac. Enable virtualisation by going to System Settings → Privacy & Security → Developer Tools and turning on “Allow virtualization”, then reboot before trying again.',
                instructions: instructionsFor(osType),
                data: {
                  vmName: macVmName,
                  status: 'virtualization-disabled',
                },
                osType,
                sharedFolderPath: sharedFolderValue,
              });
            }

            const virtualizationPermission = await vmService.isMacVirtualizationPermissionEnabled();
            if (virtualizationPermission === false) {
              console.warn(
                '[VM Launch] macOS virtualization permission explicitly disabled (AllowVirtualization defaults value = 0)'
              );
              return res.json({
                success: false,
                needsSetup: true,
                message:
                  'macOS virtualization permission is disabled. Open System Settings → Privacy & Security → Developer Tools, enable “Allow virtualization”, then reboot and try again.',
                instructions: instructionsFor(osType),
                data: {
                  vmName: macVmName,
                  status: 'virtualization-permission-disabled',
                },
                osType,
                sharedFolderPath: sharedFolderValue,
              });
            }
            if (virtualizationPermission === undefined) {
              console.info(
                '[VM Launch] Virtualization permission toggle not detected; proceeding (may not be required on this macOS version)'
              );
            }

            // Step 1: Get or create dedicated VM (prompts user for manual creation if missing)
            let vmResult: Awaited<ReturnType<typeof vmService.getOrCreateDedicatedVM>> | null =
              null;
            try {
              vmResult = await vmService.getOrCreateDedicatedVM();
            } catch (creationError: any) {
              if (creationError?.code === 'manual-setup-required') {
                return res.json({
                  success: false,
                  needsSetup: true,
                  message:
                    creationError.message ||
                    'Create the "aglit-ai-mac" VM in UTM using Virtualize → macOS, then press Launch again.',
                  instructions: instructionsFor(osType),
                  data: {
                    vmName: creationError?.vmName || macVmName,
                    status: 'needs-creation',
                  },
                  osType,
                  sharedFolderPath: sharedFolderValue,
                });
              }

              throw creationError;
            }
            if (!vmResult) {
              throw new Error('Failed to initialize virtual machine');
            }
            const vm = vmResult;
            console.log(`[VM Launch] VM status: ${vm.status}, ID: ${vm.id}`);

            // Check if the VM actually exists in UTM
            const vms = await vmService.listVMs();
            console.log(`[VM Launch] Found ${vms.length} VMs in UTM`);
            let refreshedVM = vms.find(v => v.name === vm.name);

            if (!refreshedVM) {
              console.log('[VM Launch] VM not visible yet, waiting for UTM to register it...');
              const awaitedVM = await vmService.waitForVMRegistration(vm.name);
              if (awaitedVM) {
                console.log('[VM Launch] VM detected after wait:', awaitedVM.name);
                refreshedVM = awaitedVM;
              }
            }

            if (!refreshedVM) {
              console.log('[VM Launch] VM was just created, needs to be started');
              try {
                await vmService.openUTMApp();
              } catch (openError) {
                console.warn('[VM Launch] Unable to open UTM automatically:', openError);
              }

              // VM was just created programmatically, user needs to start it
              return res.json({
                success: false,
                needsSetup: true,
                message: `VM "${vm.name}" created! Click the VM in UTM and press Play to install macOS. This uses macOS Recovery (~500MB download).`,
                instructions: instructionsFor(osType),
                data: {
                  vmId: vm.id,
                  vmName: vm.name,
                  status: vm.status,
                },
                osType,
                sharedFolderPath: sharedFolderValue,
              });
            }

            // Step 3: Start the VM if not running
            const vmToStart = refreshedVM || vm;

            if (vmToStart.status !== 'running') {
              try {
                await vmService.setupSharedFolder(vmToStart.id);
              } catch (shareError) {
                console.warn('[VM Launch] Failed to configure shared folder:', shareError);
              }
            }

            if (vmToStart.status !== 'running') {
              console.log('[VM Launch] Starting VM...');
              try {
                await vmService.startVM(vmToStart.id, 'headless');
              } catch (startError: any) {
                const message = String(startError?.message || '').toLowerCase();
                if (message.includes('cannot run on the current host machine')) {
                  const hvSupported = await vmService.isMacVirtualizationSupported();
                  const virtualizationPermission =
                    await vmService.isMacVirtualizationPermissionEnabled();
                  console.warn(
                    '[VM Launch] UTM reported host incompatibility when starting macOS VM',
                    {
                      hvSupported,
                      virtualizationPermission,
                    }
                  );
                  return res.json({
                    success: false,
                    needsSetup: true,
                    message: `UTM reported that "${vmToStart.name}" cannot run on this host. Recreate the VM on a compatible Mac (Apple Silicon) or adjust the configuration in UTM.`,
                    instructions: instructionsFor(osType),
                    data: {
                      vmId: vmToStart.id,
                      vmName: vmToStart.name,
                      status: vmToStart.status,
                    },
                    osType,
                    sharedFolderPath: sharedFolderValue,
                  });
                }

                throw startError;
              }
            }

            try {
              await vmService.openUTMApp();
            } catch (openError) {
              console.warn('[VM Launch] Unable to open UTM automatically:', openError);
            }

            console.log('[VM Launch] VM launched successfully');
            return res.json({
              success: true,
              message: 'macOS VM launched successfully',
              data: {
                vmId: vmToStart.id,
                vmName: vmToStart.name,
                status: 'running',
              },
              osType,
              sharedFolderPath: sharedFolderValue,
            });
          }

          // Windows or Linux branch
          const utmAvailable = await vmService.isUTMAvailable();
          if (!utmAvailable) {
            return res.status(500).json({
              success: false,
              error: 'UTM is not available. Please install UTM from https://mac.getutm.app/.',
            });
          }

          const vmName = VM_NAME_BY_OS[osType];
          const vm = await vmService.findVMByName(vmName);

          if (!vm) {
            console.log(`[VM Launch] ${osLabels[osType]} VM not found, prompting manual setup`);

            try {
              await vmService.openUTMApp();
            } catch (openError) {
              console.warn('[VM Launch] Unable to open UTM automatically:', openError);
            }

            return res.json({
              success: false,
              needsSetup: true,
              message: `${osLabels[osType]} VM "${vmName}" not found. Follow the steps in UTM to create it.`,
              instructions: instructionsFor(osType),
              data: {
                vmName,
                status: 'needs-creation',
              },
              osType,
              sharedFolderPath: sharedFolderValue,
            });
          }

          if (vm.status !== 'running') {
            try {
              await vmService.setupSharedFolder(vm.id);
            } catch (shareError) {
              console.warn(
                `[VM Launch] Failed to configure shared folder for ${vm.name}:`,
                shareError
              );
            }
          }

          if (vm.status !== 'running') {
            console.log(`[VM Launch] Starting existing ${osLabels[osType]} VM (${vm.id})...`);
            try {
              await vmService.startVM(vm.id, 'gui');
            } catch (startError: any) {
              const message = String(startError?.message || '').toLowerCase();
              if (message.includes('cannot run on the current host machine')) {
                return res.json({
                  success: false,
                  message: `UTM reported that "${vm.name}" cannot run on this host configuration. Recreate the VM using a ${isoLabel} installation image.`,
                  needsSetup: true,
                  instructions: instructionsFor(osType),
                  data: {
                    vmId: vm.id,
                    vmName: vm.name,
                    status: vm.status,
                  },
                  osType,
                  sharedFolderPath: sharedFolderValue,
                });
              }

              throw startError;
            }
          }

          try {
            await vmService.openUTMApp();
          } catch (openError) {
            console.warn('[VM Launch] Unable to open UTM automatically:', openError);
          }

          console.log(`[VM Launch] ${osLabels[osType]} VM launched successfully`);
          return res.json({
            success: true,
            message: `${osLabels[osType]} VM launched successfully`,
            data: {
              vmId: vm.id,
              vmName: vm.name,
              status: 'running',
            },
            osType,
            sharedFolderPath: sharedFolderValue,
          });

          // Note: The client should close the app after receiving this response
        } catch (error: any) {
          console.error('[VM Launch] Failed:', error);
          console.error('[VM Launch] Error stack:', error.stack);
          return res.status(500).json({
            success: false,
            error: error.message || 'Failed to launch VM',
            details: error.stack,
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
          const {
            vmIP,
            username,
            password,
            osType = 'macos',
            privateKeyPath,
            remoteApiPort,
          } = req.body;

          const sanitizedVmIP =
            typeof vmIP === 'string' && vmIP.trim().length > 0 ? vmIP.trim() : undefined;
          const sanitizedUsername =
            typeof username === 'string' && username.trim().length > 0
              ? username.trim()
              : undefined;

          if (!sanitizedVmIP || !sanitizedUsername) {
            return res.status(400).json({
              success: false,
              error: 'VM IP address and username are required',
            });
          }

          await vmService.setupVMWithBundledApp(
            vmId,
            sanitizedVmIP,
            sanitizedUsername,
            password,
            osType,
            typeof privateKeyPath === 'string' && privateKeyPath.trim().length > 0
              ? privateKeyPath.trim()
              : undefined,
            typeof remoteApiPort === 'number' && Number.isFinite(remoteApiPort)
              ? remoteApiPort
              : undefined
          );
          res.json({
            success: true,
            message: 'VM setup complete with bundled app and autostart configured',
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
              path: bundledApp,
            },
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
              error: 'Guest username and password are required',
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
              error: 'Username, password, and command are required',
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
              error: 'Username, password, hostPath, and guestPath are required',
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
              error: 'Username, password, guestPath, and hostPath are required',
            });
          }

          await vmService.copyFromGuest(vmId, username, password, guestPath, hostPath);
          res.json({ success: true, message: 'File copied from guest successfully' });
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
  ]);

  return baseRouter.getRouter();
}

// VM Profile Management Router
export function createVMProfileRouter(deps?: VMRouterDependencies, config?: BaseRouterConfig) {
  const { vmProfileService } = deps || createVMRouterDependencies();
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'vm-profiles',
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
              details: validationErrors,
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
    },
  ]);

  return baseRouter.getRouter();
}

// VirtualBox Installation Router
export function createVMInstallationRouter(config?: BaseRouterConfig) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'vm-installation',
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
              alreadyInstalled: true,
            });
          }

          // Check if auto-installation is supported
          if (!status.canAutoInstall) {
            return res.status(400).json({
              success: false,
              error: 'Auto-installation not supported on this platform',
              manualInstallRequired: true,
              downloadUrl: status.downloadUrl,
            });
          }

          // Set up SSE response for progress updates
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': 'Cache-Control',
          });

          // Install with progress updates
          const result = await VirtualBoxInstaller.installVirtualBox(progress => {
            res.write(`data: ${JSON.stringify(progress)}\n\n`);
          });

          // Send final result
          res.write(
            `data: ${JSON.stringify({
              stage: result.success ? 'complete' : 'error',
              message: result.success
                ? 'Installation completed successfully'
                : 'Installation failed',
              error: result.error,
              success: result.success,
            })}\n\n`
          );

          res.end();
        } catch (error: any) {
          res.status(500).json({ success: false, error: error.message });
        }
      },
    },
  ]);

  return baseRouter.getRouter();
}
