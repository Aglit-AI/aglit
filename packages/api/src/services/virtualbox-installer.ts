import { execAsync } from './utils/exec-async';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

export interface VirtualBoxInstallStatus {
  isInstalled: boolean;
  version?: string;
  installationPath?: string;
  needsInstallation: boolean;
  canAutoInstall: boolean;
  installMethod?: 'homebrew' | 'direct-download' | 'bundled' | 'manual';
  downloadUrl?: string;
}

export interface InstallationProgress {
  stage: 'checking' | 'downloading' | 'installing' | 'verifying' | 'complete' | 'error';
  message: string;
  progress?: number;
  error?: string;
}

export class VirtualBoxInstaller {
  private static readonly VIRTUALBOX_DOWNLOAD_URLS = {
    'darwin-x64': 'https://download.virtualbox.org/virtualbox/7.1.4/VirtualBox-7.1.4-165100-OSX.dmg',
    'darwin-arm64': 'https://download.virtualbox.org/virtualbox/7.1.4/VirtualBox-7.1.4-165100-OSX.dmg',
    'win32-x64': 'https://download.virtualbox.org/virtualbox/7.1.4/VirtualBox-7.1.4-165100-Win.exe',
    'linux-x64': 'https://download.virtualbox.org/virtualbox/7.1.4/virtualbox-7.1_7.1.4-165100~Ubuntu~jammy_amd64.deb'
  };

  /**
   * Check if UTM is installed and get installation status
   */
  static async checkInstallationStatus(): Promise<VirtualBoxInstallStatus> {
    try {
      // Check if UTM.app exists
      const utmAppPath = '/Applications/UTM.app';
      const utmCtlPath = '/Applications/UTM.app/Contents/MacOS/utmctl';

      if (fs.existsSync(utmAppPath) && fs.existsSync(utmCtlPath)) {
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
        installMethod: process.platform === 'darwin' ? 'homebrew' : 'manual',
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
   * Check if Homebrew is available (macOS only)
   */
  static async isHomebrewAvailable(): Promise<boolean> {
    if (process.platform !== 'darwin') return false;

    try {
      await execAsync('which brew');
      return true;
    } catch {
      return false;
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

  /**
   * Install UTM on macOS using Homebrew or direct download
   */
  private static async installUTMOnMacOS(
    reportProgress: (progress: InstallationProgress) => void
  ): Promise<{ success: boolean; error?: string }> {
    // Try Homebrew first
    if (await this.isHomebrewAvailable()) {
      reportProgress({
        stage: 'downloading',
        message: 'Installing UTM via Homebrew...'
      });

      try {
        await execAsync('brew install --cask utm', { timeout: 300000 }); // 5 minute timeout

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
        console.warn('Homebrew installation failed:', error.message);

        // Fall back to manual instructions
        reportProgress({
          stage: 'error',
          message: 'Homebrew installation failed. Please install UTM manually.',
          error: 'Please download UTM from: https://mac.getutm.app/download'
        });
        return {
          success: false,
          error: 'Homebrew installation failed. Please download UTM from: https://mac.getutm.app/download'
        };
      }
    } else {
      // No Homebrew, provide manual instructions
      return await this.installManually(reportProgress);
    }
  }

  /**
   * Install VirtualBox on macOS using Homebrew or direct download
   */
  private static async installOnMacOS(
    reportProgress: (progress: InstallationProgress) => void
  ): Promise<{ success: boolean; error?: string }> {
    // Try Homebrew first
    if (await this.isHomebrewAvailable()) {
      reportProgress({
        stage: 'downloading',
        message: 'Installing VirtualBox via Homebrew...'
      });

      try {
        await execAsync('brew install --cask virtualbox', { timeout: 300000 }); // 5 minute timeout

        reportProgress({
          stage: 'verifying',
          message: 'Verifying installation...'
        });

        // Verify installation
        const status = await this.checkInstallationStatus();
        if (status.isInstalled) {
          reportProgress({
            stage: 'complete',
            message: `VirtualBox ${status.version} installed successfully`
          });
          return { success: true };
        } else {
          throw new Error('Installation completed but VirtualBox not found');
        }
      } catch (error: any) {
        console.warn('Homebrew installation failed:', error.message);

        // Fall back to direct download
        reportProgress({
          stage: 'downloading',
          message: 'Homebrew failed, trying direct download...'
        });
        return await this.downloadAndInstallDMG(reportProgress);
      }
    } else {
      // No Homebrew, use direct download
      return await this.downloadAndInstallDMG(reportProgress);
    }
  }

  /**
   * Download and install VirtualBox DMG on macOS
   */
  private static async downloadAndInstallDMG(
    reportProgress: (progress: InstallationProgress) => void
  ): Promise<{ success: boolean; error?: string }> {
    const downloadUrl = this.VIRTUALBOX_DOWNLOAD_URLS['darwin-x64'];
    const tempDir = os.tmpdir();
    const dmgPath = path.join(tempDir, 'VirtualBox.dmg');

    try {
      reportProgress({
        stage: 'downloading',
        message: 'Downloading VirtualBox installer...'
      });

      // Download DMG
      await execAsync(`curl -L "${downloadUrl}" -o "${dmgPath}"`, { timeout: 600000 }); // 10 minute timeout

      reportProgress({
        stage: 'installing',
        message: 'Mounting installer and installing VirtualBox...'
      });

      // Mount DMG
      const { stdout: mountOutput } = await execAsync(`hdiutil attach "${dmgPath}"`);
      const mountPoint = mountOutput.split('\t').pop()?.trim();

      if (!mountPoint) {
        throw new Error('Failed to mount DMG');
      }

      try {
        // Find the installer package
        const installerPath = path.join(mountPoint, 'VirtualBox.pkg');

        if (!fs.existsSync(installerPath)) {
          throw new Error('VirtualBox.pkg not found in mounted DMG');
        }

        // Install the package (requires admin privileges)
        reportProgress({
          stage: 'installing',
          message: 'Installing VirtualBox (admin privileges required)...'
        });

        await execAsync(`sudo installer -pkg "${installerPath}" -target /`, { timeout: 300000 });

        reportProgress({
          stage: 'verifying',
          message: 'Verifying installation...'
        });

        // Verify installation
        const status = await this.checkInstallationStatus();
        if (status.isInstalled) {
          reportProgress({
            stage: 'complete',
            message: `VirtualBox ${status.version} installed successfully`
          });
          return { success: true };
        } else {
          throw new Error('Installation completed but VirtualBox not found');
        }
      } finally {
        // Unmount DMG
        try {
          await execAsync(`hdiutil detach "${mountPoint}"`);
        } catch {
          console.warn('Failed to unmount DMG, but installation may have succeeded');
        }

        // Clean up downloaded DMG
        try {
          fs.unlinkSync(dmgPath);
        } catch {
          console.warn('Failed to clean up downloaded DMG');
        }
      }
    } catch (error: any) {
      // Clean up on error
      try {
        if (fs.existsSync(dmgPath)) {
          fs.unlinkSync(dmgPath);
        }
      } catch {
        // Ignore cleanup errors
      }

      return { success: false, error: error.message };
    }
  }

  /**
   * Provide manual installation instructions for unsupported platforms
   */
  private static async installManually(
    reportProgress: (progress: InstallationProgress) => void
  ): Promise<{ success: boolean; error?: string }> {
    const platform = process.platform;
    const arch = process.arch;
    const platformKey = `${platform}-${arch}` as keyof typeof this.VIRTUALBOX_DOWNLOAD_URLS;
    const downloadUrl = this.VIRTUALBOX_DOWNLOAD_URLS[platformKey];

    reportProgress({
      stage: 'error',
      message: `Automatic installation not supported on ${platform}. Please install manually.`,
      error: `Please download VirtualBox from: ${downloadUrl || 'https://www.virtualbox.org/wiki/Downloads'}`
    });

    return {
      success: false,
      error: `Manual installation required. Download from: ${downloadUrl || 'https://www.virtualbox.org/wiki/Downloads'}`
    };
  }
}