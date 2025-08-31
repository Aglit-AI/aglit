export interface OllamaInstallationStatus {
  installed: boolean;
  version?: string;
  models: string[];
  downloading: boolean;
  downloadProgress: Record<string, { progress: number; status: string }>;
}

export interface OllamaModelInfo {
  name: string;
  size: string;
  modified: string;
  digest: string;
}

class OllamaService {
  private installationStatus: OllamaInstallationStatus | null = null;
  private statusCheckInterval: NodeJS.Timeout | null = null;

  /**
   * Check if Ollama is installed and get status
   */
  async checkInstallation(): Promise<OllamaInstallationStatus> {
    try {
      const status = await window.electronAPI.checkOllamaInstallation();
      this.installationStatus = status;
      return status;
    } catch (error) {
      console.error('Failed to check Ollama installation:', error);
      return {
        installed: false,
        models: [],
        downloading: false,
        downloadProgress: {}
      };
    }
  }

  /**
   * Install Ollama if not present
   */
  async installOllama(): Promise<boolean> {
    try {
      console.log('🔧 Installing Ollama...');
      const success = await window.electronAPI.installOllama();
      
      if (success) {
        // Refresh installation status
        await this.checkInstallation();
        
        // Start automatic model download
        this.startAutomaticModelDownload();
      }
      
      return success;
    } catch (error) {
      console.error('Failed to install Ollama:', error);
      return false;
    }
  }

  /**
   * Start automatic model download with priority
   */
  async startAutomaticModelDownload(): Promise<void> {
    try {
      const priorityModels = ['gemma3:4b-it-qat'];
      console.log('📥 Starting automatic model download...');
      
      await window.electronAPI.downloadOllamaModels(priorityModels);
      
      // Start monitoring download progress
      this.startStatusMonitoring();
    } catch (error) {
      console.error('Failed to start model download:', error);
    }
  }

  async downloadPriorityModels(): Promise<boolean> {
    try {
      console.log('🔧 Downloading priority models...');
      const priorityModels = ['gemma3:4b-it-qat'];
      
      await window.electronAPI.downloadOllamaModels(priorityModels);
      console.log('✅ Priority models downloaded successfully');
      return true;
    } catch (error) {
      console.error('❌ Failed to download priority models:', error);
      return false;
    }
  }

  /**
   * Get the best available model (prefer larger models if available)
   */
  async getBestAvailableModel(): Promise<string | null> {
    try {
      const status = await this.getStatus();
      if (!status || !status.models || status.models.length === 0) {
        return null;
      }

      // Only prefer the tool-enabled model
      const preferredModels = ['gemma3:4b-it-qat'];
      
      // Find the first available preferred model
      for (const preferredModel of preferredModels) {
        if (status.models.includes(preferredModel)) {
          return preferredModel;
        }
      }

      // Fallback to any available model
      return status.models[0] || null;
    } catch (error) {
      console.error('Failed to get best available model:', error);
      return null;
    }
  }

  /**
   * Check if a specific model is available
   */
  isModelAvailable(model: string): boolean {
    return this.installationStatus?.models?.includes(model) || false;
  }

  /**
   * Get current installation status
   */
  getStatus(): OllamaInstallationStatus | null {
    return this.installationStatus;
  }

  /**
   * Get download progress for a specific model
   */
  getDownloadProgress(model: string): { progress: number; status: string } | null {
    return this.installationStatus?.downloadProgress?.[model] || null;
  }

  /**
   * Start monitoring Ollama status for real-time updates
   */
  /**
   * Start monitoring Ollama status for real-time updates
   */
  startStatusMonitoring(): void {
    if (this.statusCheckInterval) {
      clearInterval(this.statusCheckInterval);
    }

    this.statusCheckInterval = setInterval(async () => {
      try {
        const status = await window.electronAPI.getOllamaStatus();
        this.installationStatus = status;
        
        // If download is complete, check for better models
        if (!status.downloading && status.models.length > 0) {
          const bestModel = await this.getBestAvailableModel();
                  if (bestModel && bestModel !== 'gemma3:4b-it-qat') {
          console.log(`🎉 Better model available: ${bestModel}`);
          // You could emit an event here to notify the UI
        }
        }
      } catch (error) {
        console.error('Failed to update Ollama status:', error);
      }
    }, 2000); // Check every 2 seconds
  }

  private async updateStatus(): Promise<void> {
    try {
      const status = await window.electronAPI.getOllamaStatus();
      this.installationStatus = status;

      // Check if we need to update the best model
      const bestModel = await this.getBestAvailableModel();
                        if (bestModel && bestModel !== 'gemma3:4b-it-qat') {
          console.log(`🔧 Best available model updated to: ${bestModel}`);
        }
    } catch (error) {
      console.error('Failed to update Ollama status:', error);
    }
  }

  /**
   * Stop status monitoring
   */
  stopStatusMonitoring(): void {
    if (this.statusCheckInterval) {
      clearInterval(this.statusCheckInterval);
      this.statusCheckInterval = null;
    }
  }

  /**
   * Initialize Ollama service
   */
  async initialize(): Promise<void> {
    try {
      // Check current installation status
      await this.checkInstallation();
      
      // If Ollama is not installed, offer to install it
      if (!this.installationStatus?.installed) {
        console.log('Ollama not installed. User can install it when needed.');
        return;
      }
      
      // If Ollama is installed but no models, start download
      if (this.installationStatus.installed && this.installationStatus.models.length === 0) {
        console.log('Ollama installed but no models available. Starting download...');
        await this.startAutomaticModelDownload();
      }
      
      // Start monitoring for status updates
      this.startStatusMonitoring();
    } catch (error) {
      console.error('Failed to initialize Ollama service:', error);
    }
  }

  /**
   * Cleanup service
   */
  cleanup(): void {
    this.stopStatusMonitoring();
  }
}

// Export singleton instance
export const ollamaService = new OllamaService();
