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
   * Install Homebrew on macOS
   */
  static async installHomebrew(
    reportProgress: (progress: InstallationProgress) => void
  ): Promise<{ success: boolean; error?: string }> {
    if (process.platform !== 'darwin') {
      return {
        success: false,
        error: 'Homebrew installation only supported on macOS'
      };
    }

    try {
      reportProgress({
        stage: 'installing',
        message: 'Installing package manager (Homebrew)...',
        progress: 10
      });

      // Download and install Homebrew
      // The official install script handles everything including sudo prompts
      const installCommand = `/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"`;

      reportProgress({
        stage: 'installing',
        message: 'Running Homebrew installer (may prompt for password)...',
        progress: 30
      });

      await execAsync(installCommand, { timeout: 600000 }); // 10 minute timeout

      reportProgress({
        stage: 'verifying',
        message: 'Verifying Homebrew installation...',
        progress: 80
      });

      // Verify installation
      if (await this.isHomebrewAvailable()) {
        reportProgress({
          stage: 'complete',
          message: 'Homebrew installed successfully',
          progress: 100
        });
        return { success: true };
      } else {
        throw new Error('Homebrew installation completed but brew command not found');
      }
    } catch (error: any) {
      return {
        success: false,
        error: `Failed to install Homebrew: ${error.message}`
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

  /**
   * Install UTM on macOS using Homebrew (auto-installs Homebrew if needed)
   */
  private static async installUTMOnMacOS(
    reportProgress: (progress: InstallationProgress) => void
  ): Promise<{ success: boolean; error?: string }> {
    // Check if Homebrew is available, install if needed
    if (!(await this.isHomebrewAvailable())) {
      reportProgress({
        stage: 'downloading',
        message: 'Package manager not found, installing Homebrew first...',
        progress: 5
      });

      const homebrewResult = await this.installHomebrew(reportProgress);
      if (!homebrewResult.success) {
        reportProgress({
          stage: 'error',
          message: 'Failed to install package manager. Please install UTM manually.',
          error: `Homebrew installation failed: ${homebrewResult.error}. Download UTM from: https://mac.getutm.app/download`
        });
        return {
          success: false,
          error: `Failed to install Homebrew: ${homebrewResult.error}. Please install UTM manually from: https://mac.getutm.app/download`
        };
      }
    }

    // Now install UTM via Homebrew
    reportProgress({
      stage: 'installing',
      message: 'Installing UTM via package manager...',
      progress: 50
    });

    try {
      await execAsync('brew install --cask utm', { timeout: 300000 }); // 5 minute timeout

      reportProgress({
        stage: 'verifying',
        message: 'Verifying UTM installation...',
        progress: 90
      });

      // Verify installation
      const status = await this.checkInstallationStatus();
      if (status.isInstalled) {
        reportProgress({
          stage: 'complete',
          message: `UTM ${status.version} installed successfully`,
          progress: 100
        });
        return { success: true };
      } else {
        throw new Error('Installation completed but UTM not found');
      }
    } catch (error: any) {
      console.warn('UTM installation via Homebrew failed:', error.message);

      // Fall back to manual instructions
      reportProgress({
        stage: 'error',
        message: 'UTM installation failed. Please install manually.',
        error: 'Please download UTM from: https://mac.getutm.app/download'
      });
      return {
        success: false,
        error: `UTM installation failed: ${error.message}. Please download from: https://mac.getutm.app/download`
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