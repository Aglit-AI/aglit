"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OllamaInstaller = void 0;
const tsyringe_1 = require("tsyringe");
const child_process_1 = require("child_process");
const os_1 = require("os");
const path_1 = require("path");
const os_2 = require("os");
const fs_1 = require("fs");
const util_1 = require("util");
const execAsync = (0, util_1.promisify)(child_process_1.exec);
let OllamaInstaller = class OllamaInstaller {
    constructor() {
        this.baseUrl = 'http://localhost:11434';
        this.installationStatus = {
            installed: false,
            models: [],
            downloading: false,
            downloadProgress: {}
        };
        this.checkInstallation();
    }
    /**
     * Ensure Ollama is installed and the service is running.
     * - If binary missing, installs Ollama and starts the service.
     * - If binary present but service down, starts the service and waits until ready.
     */
    async ensureRunning() {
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
            }
            catch {
                // Fall through to install if start failed
            }
            // Install fresh copy
            const installed = await this.installOllama();
            return installed;
        }
        catch (error) {
            console.error('❌ ensureRunning failed:', error);
            return false;
        }
    }
    /**
     * Check if Ollama is installed and running
     */
    async checkInstallation() {
        try {
            // Check if Ollama binary exists (handle multiple locations and PATH)
            const ollamaPath = this.getOllamaPath();
            let binaryExists = false;
            try {
                if ((0, fs_1.existsSync)(ollamaPath)) {
                    binaryExists = true;
                }
                else {
                    const { stdout } = await execAsync('which ollama');
                    binaryExists = !!stdout?.toString().trim();
                }
            }
            catch {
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
                this.installationStatus.models = data.models?.map((m) => m.name) || [];
                this.installationStatus.version = await this.getOllamaVersion();
            }
            else {
                // Binary exists but service not running
                this.installationStatus.installed = false;
            }
        }
        catch (error) {
            this.installationStatus.installed = false;
        }
        return this.installationStatus;
    }
    /**
     * Install Ollama if not present
     */
    async installOllama() {
        try {
            const currentPlatform = (0, os_1.platform)();
            console.log(`🔧 Installing Ollama for ${currentPlatform}...`);
            let installCommand;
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
        }
        catch (error) {
            console.error('❌ Ollama installation failed:', error);
            return false;
        }
    }
    /**
     * Install Ollama on Windows
     */
    async installOllamaWindows() {
        try {
            // Download Windows installer
            const installerUrl = 'https://github.com/ollama/ollama/releases/latest/download/ollama-windows-amd64.msi';
            const installerPath = (0, path_1.join)((0, os_2.homedir)(), 'Downloads', 'ollama-installer.msi');
            console.log('📥 Downloading Ollama Windows installer...');
            const response = await fetch(installerUrl);
            const buffer = await response.arrayBuffer();
            // Write installer to disk
            const fs = await Promise.resolve().then(() => __importStar(require('fs/promises')));
            await fs.writeFile(installerPath, Buffer.from(buffer));
            // Run installer silently
            const { stdout, stderr } = await execAsync(`msiexec /i "${installerPath}" /quiet`);
            // Start Ollama service
            await this.startOllamaService();
            return true;
        }
        catch (error) {
            console.error('❌ Windows Ollama installation failed:', error);
            return false;
        }
    }
    /**
     * Start Ollama service
     */
    async startOllamaService() {
        try {
            const ollamaPath = this.getOllamaPath();
            // Make sure binary is executable (Unix systems)
            if ((0, os_1.platform)() !== 'win32') {
                try {
                    (0, fs_1.chmodSync)(ollamaPath, '755');
                }
                catch { }
            }
            // Start Ollama in background; support both absolute path and PATH lookup
            const useShell = !(0, fs_1.existsSync)(ollamaPath) || ollamaPath === 'ollama';
            const cmd = ollamaPath || 'ollama';
            const child = (0, child_process_1.spawn)(cmd, ['serve'], {
                detached: true,
                stdio: 'ignore',
                shell: useShell
            });
            try {
                child.unref();
            }
            catch { }
            console.log('🚀 Ollama service started');
        }
        catch (error) {
            console.error('❌ Failed to start Ollama service:', error);
        }
    }
    /**
     * Wait for Ollama to be ready
     */
    async waitForOllamaReady() {
        const maxAttempts = 60;
        const delay = 1000; // 1 second
        for (let i = 0; i < maxAttempts; i++) {
            try {
                const response = await fetch(`${this.baseUrl}/api/tags`);
                if (response.ok) {
                    console.log('✅ Ollama is ready');
                    return;
                }
            }
            catch (error) {
                // Service not ready yet
            }
            await new Promise(resolve => setTimeout(resolve, delay));
        }
        throw new Error('Ollama service failed to start within 30 seconds');
    }
    /**
     * Download models with priority (fast model first, then better model)
     */
    async downloadModels(priorityModels = ['qwen2.5:7b-instruct']) {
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
        }
        finally {
            this.installationStatus.downloading = false;
        }
    }
    /**
     * Download a specific model with progress tracking
     */
    async downloadModel(model) {
        return new Promise((resolve, reject) => {
            const ollamaPath = this.getOllamaPath();
            const process = (0, child_process_1.spawn)(ollamaPath, ['pull', model]);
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
                }
                else {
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
    getBestAvailableModel() {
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
    async getOllamaVersion() {
        try {
            const ollamaPath = this.getOllamaPath();
            const { stdout } = await execAsync(`"${ollamaPath}" --version`);
            return stdout.trim();
        }
        catch (error) {
            return undefined;
        }
    }
    /**
     * Get Ollama binary path
     */
    getOllamaPath() {
        const currentPlatform = (0, os_1.platform)();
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
    getStatus() {
        return { ...this.installationStatus };
    }
    /**
     * Check if a specific model is available
     */
    isModelAvailable(model) {
        return this.installationStatus.models.includes(model);
    }
    /**
     * Get download progress for a model
     */
    getDownloadProgress(model) {
        return this.installationStatus.downloadProgress[model] || null;
    }
    /**
     * List available models (required by model router)
     */
    async listModels() {
        await this.checkInstallation();
        return this.installationStatus.models;
    }
    /**
     * Install Ollama (wrapper for existing method)
     */
    async install() {
        return await this.installOllama();
    }
    /**
     * Start Ollama service (wrapper for existing method)
     */
    async start() {
        await this.startOllamaService();
        await this.waitForOllamaReady();
    }
    /**
     * Stop Ollama service
     */
    async stop() {
        try {
            // For now, we don't actively stop Ollama since it runs as a system service
            // In a production environment, you might want to implement proper service stopping
            console.log('🛑 Ollama stop requested (not implemented - service continues running)');
        }
        catch (error) {
            console.error('❌ Failed to stop Ollama service:', error);
            throw error;
        }
    }
    /**
     * Pull a specific model
     */
    async pullModel(modelName) {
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
    async removeModel(modelName) {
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
        }
        catch (error) {
            console.error(`❌ Failed to remove model ${modelName}:`, error);
            throw error;
        }
    }
};
exports.OllamaInstaller = OllamaInstaller;
exports.OllamaInstaller = OllamaInstaller = __decorate([
    (0, tsyringe_1.singleton)(),
    __metadata("design:paramtypes", [])
], OllamaInstaller);
