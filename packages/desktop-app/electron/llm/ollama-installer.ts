import { singleton } from 'tsyringe';
import { spawn, exec } from 'child_process';
import { platform } from 'os';
import { join } from 'path';
import { homedir } from 'os';
import { existsSync, chmodSync } from 'fs';
import { promisify } from 'util';

const execAsync = promisify(exec);

export interface OllamaInstallationStatus {
  installed: boolean;
  version?: string;
  models: string[];
  downloading: boolean;
  downloadProgress: Record<string, { progress: number; status: string }>;
}

@singleton()
export class OllamaInstaller {
  private baseUrl = 'http://localhost:11434';
  private installationStatus: OllamaInstallationStatus = {
    installed: false,
    models: [],
    downloading: false,
    downloadProgress: {}
  };

  constructor() {
    this.checkInstallation();
  }

  /**
   * Ensure Ollama is installed and the service is running.
   * - If binary missing, installs Ollama and starts the service.
   * - If binary present but service down, starts the service and waits until ready.
   */
  async ensureRunning(): Promise<boolean> {
    try {
      const status = await this.checkInstallation();
      if (status.installed) {
        // Service appears up
        return true;
      }

      // Try starting service if binary exists
      try {
        await this.startOllamaService();
        await this.waitForOllamaReady();
        this.installationStatus.installed = true;
        this.installationStatus.version = await this.getOllamaVersion();
        return true;
      } catch {
        // Fall through to install if start failed
      }

      // Install fresh copy
      const installed = await this.installOllama();
      return installed;
    } catch (error) {
      console.error('❌ ensureRunning failed:', error);
      return false;
    }
  }

  /**
   * Check if Ollama is installed and running
   */
  async checkInstallation(): Promise<OllamaInstallationStatus> {
    try {
      // Check if Ollama binary exists (handle multiple locations and PATH)
      const ollamaPath = this.getOllamaPath();
      let binaryExists = false;
      try {
        if (existsSync(ollamaPath)) {
          binaryExists = true;
        } else {
          const { stdout } = await execAsync('which ollama');
          binaryExists = !!stdout?.toString().trim();
        }
      } catch {
        binaryExists = false;
      }
      
      if (!binaryExists) {
        this.installationStatus.installed = false;
        return this.installationStatus;
      }

      // Check if Ollama is running
      const response = await fetch(`${this.baseUrl}/api/tags`);
      if (response.ok) {
        const data = await response.json();
        this.installationStatus.installed = true;
        this.installationStatus.models = data.models?.map((m: any) => m.name) || [];
        this.installationStatus.version = await this.getOllamaVersion();
      } else {
        // Binary exists but service not running
        this.installationStatus.installed = false;
      }
    } catch (error) {
      this.installationStatus.installed = false;
    }

    return this.installationStatus;
  }

  /**
   * Install Ollama if not present
   */
  async installOllama(): Promise<boolean> {
    try {
      const currentPlatform = platform();
      console.log(`🔧 Installing Ollama for ${currentPlatform}...`);

      let installCommand: string;

      switch (currentPlatform) {
        case 'darwin':
          installCommand = 'curl -fsSL https://ollama.ai/install.sh | sh';
          break;
        case 'linux':
          installCommand = 'curl -fsSL https://ollama.ai/install.sh | sh';
          break;
        case 'win32':
          // For Windows, we'll need to download the installer
          return await this.installOllamaWindows();
        default:
          throw new Error(`Unsupported platform: ${currentPlatform}`);
      }

      const { stdout, stderr } = await execAsync(installCommand);
      console.log('✅ Ollama installation completed');
      
      // Start Ollama service
      await this.startOllamaService();
      
      // Wait for service to be ready
      await this.waitForOllamaReady();
      
      this.installationStatus.installed = true;
      this.installationStatus.version = await this.getOllamaVersion();
      
      return true;
    } catch (error) {
      console.error('❌ Ollama installation failed:', error);
      return false;
    }
  }

  /**
   * Install Ollama on Windows
   */
  private async installOllamaWindows(): Promise<boolean> {
    try {
      // Download Windows installer
      const installerUrl = 'https://github.com/ollama/ollama/releases/latest/download/ollama-windows-amd64.msi';
      const installerPath = join(homedir(), 'Downloads', 'ollama-installer.msi');
      
      console.log('📥 Downloading Ollama Windows installer...');
      const response = await fetch(installerUrl);
      const buffer = await response.arrayBuffer();
      
      // Write installer to disk
      const fs = await import('fs/promises');
      await fs.writeFile(installerPath, Buffer.from(buffer));
      
      // Run installer silently
      const { stdout, stderr } = await execAsync(`msiexec /i "${installerPath}" /quiet`);
      
      // Start Ollama service
      await this.startOllamaService();
      
      return true;
    } catch (error) {
      console.error('❌ Windows Ollama installation failed:', error);
      return false;
    }
  }

  /**
   * Start Ollama service
   */
  private async startOllamaService(): Promise<void> {
    try {
      const ollamaPath = this.getOllamaPath();
      
      // Make sure binary is executable (Unix systems)
      if (platform() !== 'win32') {
        try { chmodSync(ollamaPath, '755'); } catch {}
      }
      
      // Start Ollama in background; support both absolute path and PATH lookup
      const useShell = !existsSync(ollamaPath) || ollamaPath === 'ollama';
      const cmd = ollamaPath || 'ollama';
      const child = spawn(cmd, ['serve'], {
        detached: true,
        stdio: 'ignore',
        shell: useShell
      });
      try { child.unref(); } catch {}
      
      console.log('🚀 Ollama service started');
    } catch (error) {
      console.error('❌ Failed to start Ollama service:', error);
    }
  }

  /**
   * Wait for Ollama to be ready
   */
  private async waitForOllamaReady(): Promise<void> {
    const maxAttempts = 60;
    const delay = 1000; // 1 second
    
    for (let i = 0; i < maxAttempts; i++) {
      try {
        const response = await fetch(`${this.baseUrl}/api/tags`);
        if (response.ok) {
          console.log('✅ Ollama is ready');
          return;
        }
      } catch (error) {
        // Service not ready yet
      }
      
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    
    throw new Error('Ollama service failed to start within 30 seconds');
  }

  /**
   * Download models with priority (fast model first, then better model)
   */
      async downloadModels(priorityModels: string[] = ['qwen2.5:7b-instruct']): Promise<void> {
    if (this.installationStatus.downloading) {
      console.log('⏳ Model download already in progress');
      return;
    }

    this.installationStatus.downloading = true;
    
    try {
      for (const model of priorityModels) {
        if (this.installationStatus.models.includes(model)) {
          console.log(`✅ Model ${model} already available`);
          continue;
        }

        console.log(`📥 Downloading model: ${model}`);
        this.installationStatus.downloadProgress[model] = { progress: 0, status: 'Starting download...' };
        
        await this.downloadModel(model);
        
        this.installationStatus.models.push(model);
        this.installationStatus.downloadProgress[model] = { progress: 100, status: 'Download complete' };
        
        console.log(`✅ Model ${model} downloaded successfully`);
      }
    } finally {
      this.installationStatus.downloading = false;
    }
  }

  /**
   * Download a specific model with progress tracking
   */
  private async downloadModel(model: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const ollamaPath = this.getOllamaPath();
      const process = spawn(ollamaPath, ['pull', model]);
      
      let output = '';
      
      process.stdout?.on('data', (data) => {
        const chunk = data.toString();
        output += chunk;
        
        // Parse progress from output
        const progressMatch = chunk.match(/(\d+(?:\.\d+)?)%/);
        if (progressMatch) {
          const progress = parseFloat(progressMatch[1]);
          this.installationStatus.downloadProgress[model] = { 
            progress, 
            status: `Downloading... ${progress.toFixed(1)}%` 
          };
        }
      });
      
      process.stderr?.on('data', (data) => {
        const chunk = data.toString();
        output += chunk;
        
        // Update status with error info
        if (chunk.includes('error')) {
          this.installationStatus.downloadProgress[model] = { 
            progress: this.installationStatus.downloadProgress[model]?.progress || 0, 
            status: `Error: ${chunk.trim()}` 
          };
        }
      });
      
      process.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`Model download failed with code ${code}: ${output}`));
        }
      });
      
      process.on('error', (error) => {
        reject(error);
      });
    });
  }

  /**
   * Get the best available model (prefer larger models if available)
   */
  getBestAvailableModel(): string | null {
    const preferredModels = ['qwen2.5:7b-instruct'];
    
    for (const model of preferredModels) {
      if (this.installationStatus.models.includes(model)) {
        return model;
      }
    }
    
    return null;
  }

  /**
   * Get Ollama version
   */
  private async getOllamaVersion(): Promise<string | undefined> {
    try {
      const ollamaPath = this.getOllamaPath();
      const { stdout } = await execAsync(`"${ollamaPath}" --version`);
      return stdout.trim();
    } catch (error) {
      return undefined;
    }
  }

  /**
   * Get Ollama binary path
   */
  private getOllamaPath(): string {
    const currentPlatform = platform();
    
    switch (currentPlatform) {
      case 'darwin':
        return '/usr/local/bin/ollama';
      case 'linux':
        return '/usr/local/bin/ollama';
      case 'win32':
        return 'C:\\Program Files\\Ollama\\ollama.exe';
      default:
        throw new Error(`Unsupported platform: ${currentPlatform}`);
    }
  }

  /**
   * Get current installation status
   */
  getStatus(): OllamaInstallationStatus {
    return { ...this.installationStatus };
  }

  /**
   * Check if a specific model is available
   */
  isModelAvailable(model: string): boolean {
    return this.installationStatus.models.includes(model);
  }

  /**
   * Get download progress for a model
   */
  getDownloadProgress(model: string): { progress: number; status: string } | null {
    return this.installationStatus.downloadProgress[model] || null;
  }

  /**
   * List available models (required by model router)
   */
  async listModels(): Promise<string[]> {
    await this.checkInstallation();
    return this.installationStatus.models;
  }

  /**
   * Install Ollama (wrapper for existing method)
   */
  async install(): Promise<boolean> {
    return await this.installOllama();
  }

  /**
   * Start Ollama service (wrapper for existing method)
   */
  async start(): Promise<void> {
    await this.startOllamaService();
    await this.waitForOllamaReady();
  }

  /**
   * Stop Ollama service
   */
  async stop(): Promise<void> {
    try {
      // For now, we don't actively stop Ollama since it runs as a system service
      // In a production environment, you might want to implement proper service stopping
      console.log('🛑 Ollama stop requested (not implemented - service continues running)');
    } catch (error) {
      console.error('❌ Failed to stop Ollama service:', error);
      throw error;
    }
  }

  /**
   * Pull a specific model
   */
  async pullModel(modelName: string): Promise<void> {
    if (!modelName) {
      throw new Error('Model name is required');
    }

    console.log(`📥 Pulling model: ${modelName}`);
    await this.downloadModel(modelName);
    
    // Add to our models list
    if (!this.installationStatus.models.includes(modelName)) {
      this.installationStatus.models.push(modelName);
    }
  }

  /**
   * Remove a specific model
   */
  async removeModel(modelName: string): Promise<void> {
    if (!modelName) {
      throw new Error('Model name is required');
    }

    try {
      const ollamaPath = this.getOllamaPath();
      const { stdout, stderr } = await execAsync(`"${ollamaPath}" rm "${modelName}"`);
      
      // Remove from our models list
      const index = this.installationStatus.models.indexOf(modelName);
      if (index > -1) {
        this.installationStatus.models.splice(index, 1);
      }
      
      console.log(`🗑️ Model ${modelName} removed successfully`);
    } catch (error) {
      console.error(`❌ Failed to remove model ${modelName}:`, error);
      throw error;
    }
  }
}
