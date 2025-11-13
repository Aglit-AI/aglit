import { execAsync } from './utils/exec-async';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

const UTM_DOWNLOAD_URL = 'https://github.com/utmapp/UTM/releases/latest/download/UTM.dmg';

export interface VirtualBoxInstallStatus {
  isInstalled: boolean;
  version?: string;
  installationPath?: string;
  needsInstallation: boolean;
  canAutoInstall: boolean;
  installMethod?: 'direct-download' | 'bundled' | 'manual';
  downloadUrl?: string;
}

export interface InstallationProgress {
  stage: 'checking' | 'downloading' | 'installing' | 'verifying' | 'complete' | 'error';
  message: string;
  progress?: number;
  error?: string;
}

export class VirtualBoxInstaller {

  /**
   * Check if UTM is installed and get installation status
   */
  static async checkInstallationStatus(): Promise<VirtualBoxInstallStatus> {
    try {
      // Check if UTM.app exists
      const utmPaths = [
        '/Applications/UTM.app',
        path.join(os.homedir(), 'Applications', 'UTM.app')
      ];

      const installedPath = utmPaths.find(candidate => fs.existsSync(candidate));
      const utmAppPath = installedPath ?? utmPaths[0];
      const utmCtlPath = path.join(utmAppPath, 'Contents', 'MacOS', 'utmctl');

      if (installedPath && fs.existsSync(utmCtlPath)) {
        // Try to get UTM version
        let version = 'Unknown';
        try {
          const { stdout } = await execAsync(`"${utmCtlPath}" --version`);
          version = stdout.trim();
        } catch {
          // Version detection failed, but UTM is installed
        }

        return {
          isInstalled: true,
          version,
          installationPath: utmAppPath,
          needsInstallation: false,
          canAutoInstall: false
        };
      }

      // UTM not installed - check if we have bundled version
      const bundledUTMPath = path.join(process.resourcesPath || '', 'utm', 'UTM.app');
      if (fs.existsSync(bundledUTMPath)) {
        return {
          isInstalled: false,
          needsInstallation: true,
          canAutoInstall: true,
          installMethod: 'bundled'
        };
      }

      // No UTM found - need to download
      return {
        isInstalled: false,
        needsInstallation: true,
        canAutoInstall: process.platform === 'darwin',
        installMethod: process.platform === 'darwin' ? 'direct-download' : 'manual',
        downloadUrl: 'https://mac.getutm.app/download'
      };
    } catch (error) {
      return {
        isInstalled: false,
        needsInstallation: true,
        canAutoInstall: false,
        installMethod: 'manual',
        downloadUrl: 'https://mac.getutm.app/download'
      };
    }
  }

  /**
   * Install UTM using the best available method
   */
  static async installVirtualBox(
    progressCallback?: (progress: InstallationProgress) => void
  ): Promise<{ success: boolean; error?: string }> {
    const reportProgress = (progress: InstallationProgress) => {
      console.log(`[UTM Install] ${progress.stage}: ${progress.message}`);
      progressCallback?.(progress);
    };

    try {
      reportProgress({
        stage: 'checking',
        message: 'Checking VM runtime availability...'
      });

      // Check if already installed
      const status = await this.checkInstallationStatus();
      if (status.isInstalled) {
        reportProgress({
          stage: 'complete',
          message: `UTM ${status.version} is already installed`
        });
        return { success: true };
      }

      // Determine installation method
      if (status.installMethod === 'bundled') {
        return await this.installBundledUTM(reportProgress);
      } else if (process.platform === 'darwin') {
        return await this.installUTMOnMacOS(reportProgress);
      } else {
        return await this.installManually(reportProgress);
      }
    } catch (error: any) {
      reportProgress({
        stage: 'error',
        message: 'Installation failed',
        error: error.message
      });
      return { success: false, error: error.message };
    }
  }

  /**
   * Install bundled UTM app by copying to Applications folder
   */
  private static async installBundledUTM(
    reportProgress: (progress: InstallationProgress) => void
  ): Promise<{ success: boolean; error?: string }> {
    const bundledUTMPath = path.join(process.resourcesPath || '', 'utm', 'UTM.app');
    const targetPath = '/Applications/UTM.app';

    try {
      reportProgress({
        stage: 'installing',
        message: 'Installing bundled UTM to Applications folder...'
      });

      // Copy bundled UTM to Applications
      await execAsync(`cp -R "${bundledUTMPath}" "${targetPath}"`);

      reportProgress({
        stage: 'verifying',
        message: 'Verifying installation...'
      });

      // Verify installation
      const status = await this.checkInstallationStatus();
      if (status.isInstalled) {
        reportProgress({
          stage: 'complete',
          message: `UTM ${status.version} installed successfully`
        });
        return { success: true };
      } else {
        throw new Error('Installation completed but UTM not found');
      }
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }

  private static async downloadUtmDmg(): Promise<string> {
    const dmgPath = path.join(os.tmpdir(), `UTM-${Date.now()}.dmg`);
    await execAsync(`curl -L -o "${dmgPath}" "${UTM_DOWNLOAD_URL}"`, { timeout: 600000 });
    return dmgPath;
  }

  private static async installUtmFromDmg(dmgPath: string): Promise<void> {
    const mountPoint = path.join('/Volumes', `UTM-${Date.now()}`);

    try {
      await execAsync(`hdiutil attach "${dmgPath}" -mountpoint "${mountPoint}" -nobrowse -quiet`);
      const sourceApp = path.join(mountPoint, 'UTM.app');
      const systemTarget = '/Applications/UTM.app';
      const userTargetDir = path.join(os.homedir(), 'Applications');
      const userTarget = path.join(userTargetDir, 'UTM.app');

      try {
        if (fs.existsSync(systemTarget)) {
          await execAsync(`rm -rf "${systemTarget}"`);
        }
        await execAsync(`cp -R "${sourceApp}" "${systemTarget}"`);
      } catch (systemError) {
        console.warn('[UTM Install] Failed to copy to /Applications, falling back to ~/Applications:', systemError);
        await execAsync(`mkdir -p "${userTargetDir}"`);
        if (fs.existsSync(userTarget)) {
          await execAsync(`rm -rf "${userTarget}"`);
        }
        await execAsync(`cp -R "${sourceApp}" "${userTarget}"`);
      }
    } finally {
      try {
        await execAsync(`hdiutil detach "${mountPoint}" -quiet`);
      } catch (error) {
        console.warn('[UTM Install] Failed to detach disk image:', error);
      }

      try {
        if (fs.existsSync(dmgPath)) {
          fs.unlinkSync(dmgPath);
        }
      } catch (error) {
        console.warn('[UTM Install] Failed to delete dmg:', error);
      }
    }
  }

  /**
   * Install UTM on macOS by downloading the official disk image
   */
  private static async installUTMOnMacOS(
    reportProgress: (progress: InstallationProgress) => void
  ): Promise<{ success: boolean; error?: string }> {
    try {
      reportProgress({
        stage: 'downloading',
        message: 'Downloading UTM disk image...',
        progress: 10
      });

      const dmgPath = await this.downloadUtmDmg();

      reportProgress({
        stage: 'installing',
        message: 'Installing UTM (may prompt for password)...',
        progress: 50
      });

      await this.installUtmFromDmg(dmgPath);

      reportProgress({
        stage: 'verifying',
        message: 'Verifying UTM installation...',
        progress: 90
      });

      const status = await this.checkInstallationStatus();
      if (status.isInstalled) {
        reportProgress({
          stage: 'complete',
          message: `UTM ${status.version} installed successfully`,
          progress: 100
        });
        return { success: true };
      }

      throw new Error('Installation completed but UTM not found');
    } catch (error: any) {
      reportProgress({
        stage: 'error',
        message: 'UTM installation failed. Please install manually.',
        error: 'Download UTM from https://mac.getutm.app/download and copy it to /Applications'
      });

      return {
        success: false,
        error: `UTM installation failed: ${error.message}`
      };
    }
  }


  /**
   * Provide manual installation instructions for unsupported platforms
   */
  private static async installManually(
    reportProgress: (progress: InstallationProgress) => void
  ): Promise<{ success: boolean; error?: string }> {
    reportProgress({
      stage: 'error',
      message: 'Automatic installation not supported. Please install UTM manually.',
      error: 'Please download UTM from: https://mac.getutm.app/download'
    });

    return {
      success: false,
      error: 'Manual installation required. Download from: https://mac.getutm.app/download'
    };
  }
}
