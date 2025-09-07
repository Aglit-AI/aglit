import axios from 'axios';
import { spawn, ChildProcess } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';

interface ParseResponse {
  success: boolean;
  content?: string;
  metadata?: {
    source_url?: string;
    filename?: string;
    file_type?: string;
    content_length?: number;
    file_size?: number;
    pages?: number;
    total_citations?: number;
    citations_enabled?: boolean;
    parsing_method?: string;
  };
  citations?: Citation[];
  error?: string;
}

interface Citation {
  id: string;
  page: number;
  bbox?: {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    width: number;
    height: number;
    coordinate_system: string;
  };
  text: string;
  text_snippet: string;
  item_type: string;
  char_span?: {
    start: number;
    end: number;
    length?: number;
  };
  source_url: string;
  extraction_timestamp?: string;
}

export class DoclingDocParsingService {
  private baseUrl = 'http://127.0.0.1:8000';
  private process: ChildProcess | null = null;
  private isStarting = false;
  private startupTimeout: NodeJS.Timeout | null = null;

  // Auto-shutdown after 5 minutes of inactivity to save memory
  private readonly IDLE_SHUTDOWN_TIME = 5 * 60 * 1000; // 5 minutes
  private idleTimeout: NodeJS.Timeout | null = null;

  private resetIdleTimer(): void {
    if (this.idleTimeout) {
      clearTimeout(this.idleTimeout);
    }
    this.idleTimeout = setTimeout(() => {
      console.log('📖 Docling service idle timeout - shutting down to save memory');
      this.stopService();
    }, this.IDLE_SHUTDOWN_TIME);
  }

  private async startService(): Promise<boolean> {
    if (this.process || this.isStarting) {
      return true;
    }

    console.log('📖 Starting Docling service on-demand...');
    this.isStarting = true;

    try {
      // Find the services directory - use process.cwd() to get the current working directory
      // This ensures we always find the services directory regardless of where the compiled JS is located
      const servicesDir = path.join(process.cwd(), 'services/docling');
      
      if (!fs.existsSync(servicesDir)) {
        console.error('📖 Docling service directory not found:', servicesDir);
        this.isStarting = false;
        return false;
      }

      // Start the Python service using the virtual environment's Python
      const pythonPath = path.join(servicesDir, 'venv/bin/python');
      const usePython = fs.existsSync(pythonPath) ? pythonPath : 'python3';
      
      console.log('📖 Using Python executable:', usePython);
      this.process = spawn(usePython, ['app.py'], {
        cwd: servicesDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env }
      });

      if (!this.process) {
        console.error('📖 Failed to spawn Docling process');
        this.isStarting = false;
        return false;
      }

      console.log('📖 Docling process started with PID:', this.process.pid);

      // Handle process events
      this.process.on('error', (error) => {
        console.error('📖 Docling process error:', error);
        this.process = null;
        this.isStarting = false;
      });

      this.process.on('exit', (code) => {
        console.log('📖 Docling process exited with code:', code);
        this.process = null;
        this.isStarting = false;
      });

      // Capture output for debugging
      if (this.process.stdout) {
        this.process.stdout.on('data', (data) => {
          console.log('📖 Docling stdout:', data.toString().trim());
        });
      }

      if (this.process.stderr) {
        this.process.stderr.on('data', (data) => {
          console.log('📖 Docling stderr:', data.toString().trim());
        });
      }

      // Wait for service to be ready with a timeout
      console.log('📖 Waiting for Docling service to become ready...');
      const maxWaitTime = 30000; // 30 seconds
      const checkInterval = 1000; // 1 second
      let waitTime = 0;
      
      while (waitTime < maxWaitTime) {
        await new Promise(resolve => setTimeout(resolve, checkInterval));
        waitTime += checkInterval;
        
        const health = await this.checkServiceHealth();
        if (health.status === 'healthy') {
          console.log('📖 Docling service is now ready!');
          this.isStarting = false;
          this.resetIdleTimer();
          return true;
        }
      }
      
      console.log('📖 Docling service failed to become ready within timeout');
      this.isStarting = false;
      return false;

    } catch (error) {
      console.error('📖 Failed to start Docling service:', error);
      this.isStarting = false;
      return false;
    }
  }

  private stopService(): void {
    if (this.idleTimeout) {
      clearTimeout(this.idleTimeout);
      this.idleTimeout = null;
    }

    if (this.startupTimeout) {
      clearTimeout(this.startupTimeout);
      this.startupTimeout = null;
    }

    if (this.process) {
      console.log('📖 Stopping Docling service');
      this.process.kill('SIGTERM');
      
      // Force kill after 5 seconds if it doesn't stop gracefully
      setTimeout(() => {
        if (this.process) {
          console.log('📖 Force killing Docling service');
          this.process.kill('SIGKILL');
        }
      }, 5000);
      
      this.process = null;
    }
  }

  async ensureServiceRunning(): Promise<boolean> {
    // Check if service is already running
    const health = await this.checkServiceHealth();
    if (health.status === 'healthy') {
      this.resetIdleTimer();
      return true;
    }

    // Start service if not running
    return await this.startService();
  }

  async parseFromUrl(url: string): Promise<ParseResponse> {
    // Ensure service is running before making request
    const serviceReady = await this.ensureServiceRunning();
    if (!serviceReady) {
      return {
        success: false,
        error: 'Failed to start Docling service'
      };
    }

    try {
      const response = await axios.post(
        `${this.baseUrl}/parse/url`,
        {
          url: url,
        },
        {
          timeout: 180000, // 3 minute timeout to allow for service startup + document processing
          headers: {
            'Content-Type': 'application/json',
          },
        }
      );

      return response.data;
    } catch (error: any) {
      if (error.code === 'ECONNREFUSED') {
        return {
          success: false,
          error:
            'Docling service is not running. Please start the service with: ./services/docling/start.sh',
        };
      }

      if (error.response?.status === 400) {
        return {
          success: false,
          error: error.response.data?.detail || 'Invalid URL or document format',
        };
      }

      return {
        success: false,
        error: `Document parsing failed: ${error.message}`,
      };
    }
  }

  async parseWithCitations(url: string, enableCitations: boolean = true): Promise<ParseResponse> {
    // Ensure service is running before making request
    const serviceReady = await this.ensureServiceRunning();
    if (!serviceReady) {
      return {
        success: false,
        error: 'Failed to start Docling service'
      };
    }

    try {
      const response = await axios.post(`${this.baseUrl}/parse/cited`, 
        { 
          url,
          enable_citations: enableCitations
        },
        { timeout: 180000 }
      );
      return response.data;
    } catch (error: any) {
      if (error.code === 'ECONNREFUSED') {
        return {
          success: false,
          error:
            'Docling service is not running. Please start the service with: ./services/docling/start.sh',
        };
      }

      if (error.response?.status === 400) {
        return {
          success: false,
          error: error.response.data?.detail || 'Invalid URL or document format',
        };
      }

      return {
        success: false,
        error: `Citation-enabled parsing failed: ${error.message}`,
      };
    }
  }

  async parseFromFile(filePath: string, fileName: string): Promise<ParseResponse> {
    // Ensure service is running before making request
    const serviceReady = await this.ensureServiceRunning();
    if (!serviceReady) {
      return {
        success: false,
        error: 'Failed to start Docling service'
      };
    }

    try {
      const FormData = require('form-data');
      const fs = require('fs');

      const form = new FormData();
      form.append('file', fs.createReadStream(filePath), fileName);

      const response = await axios.post(`${this.baseUrl}/parse/upload`, form, {
        timeout: 180000, // 3 minute timeout to allow for service startup + document processing
        headers: {
          ...form.getHeaders(),
        },
      });

      return response.data;
    } catch (error: any) {
      if (error.code === 'ECONNREFUSED') {
        return {
          success: false,
          error:
            'Docling service is not running. Please start the service with: ./services/docling/start.sh',
        };
      }

      return {
        success: false,
        error: `Document parsing failed: ${error.message}`,
      };
    }
  }

  async checkServiceHealth(): Promise<{
    status: 'healthy' | 'unhealthy';
    service?: string;
    error?: string;
  }> {
    try {
      const response = await axios.get(`${this.baseUrl}/health`, {
        timeout: 5000,
      });

      return {
        status: response.data.status === 'healthy' ? 'healthy' : 'unhealthy',
        service: response.data.service,
      };
    } catch (error: any) {
      return {
        status: 'unhealthy',
        error:
          error.code === 'ECONNREFUSED'
            ? 'Service not running'
            : `Health check failed: ${error.message}`,
      };
    }
  }

  async parseEnhanced(url: string): Promise<ParseResponse> {
    // Ensure service is running before making request
    const serviceReady = await this.ensureServiceRunning();
    if (!serviceReady) {
      return {
        success: false,
        error: 'Failed to start Docling service'
      };
    }

    try {
      const response = await axios.post(
        `${this.baseUrl}/parse/enhanced`,
        {
          url: url,
        },
        {
          timeout: 180000,
          headers: {
            'Content-Type': 'application/json',
          },
        }
      );

      return response.data;
    } catch (error: any) {
      if (error.code === 'ECONNREFUSED') {
        return {
          success: false,
          error:
            'Docling service is not running. Please start the service with: ./services/docling/start.sh',
        };
      }

      return {
        success: false,
        error: `Enhanced parsing failed: ${error.message}`,
      };
    }
  }

  async parseDebug(url: string): Promise<ParseResponse> {
    // Ensure service is running before making request
    const serviceReady = await this.ensureServiceRunning();
    if (!serviceReady) {
      return {
        success: false,
        error: 'Failed to start Docling service'
      };
    }

    try {
      const response = await axios.post(
        `${this.baseUrl}/parse/debug`,
        {
          url: url,
        },
        {
          timeout: 180000,
          headers: {
            'Content-Type': 'application/json',
          },
        }
      );

      return response.data;
    } catch (error: any) {
      if (error.code === 'ECONNREFUSED') {
        return {
          success: false,
          error:
            'Docling service is not running. Please start the service with: ./services/docling/start.sh',
        };
      }

      return {
        success: false,
        error: `Debug parsing failed: ${error.message}`,
      };
    }
  }

  async getSupportedFormats(): Promise<string[]> {
    try {
      const response = await axios.get(`${this.baseUrl}/formats`, {
        timeout: 5000,
      });

      return response.data.supported_formats || [];
    } catch (error: any) {
      console.warn('Failed to get supported formats:', error.message);
      return ['.pdf', '.docx', '.pptx', '.xlsx', '.html', '.md', '.txt'];
    }
  }
}
