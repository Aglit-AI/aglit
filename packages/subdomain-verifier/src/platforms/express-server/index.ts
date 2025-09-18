/**
 * Express Server Implementation
 *
 * Standalone server for enterprises who want to self-host
 * the subdomain verification service
 */

import express from 'express';
import cors from 'cors';
import { VerificationService } from '../../core/services/verification.service';
import { MemoryStorage } from '../../storage/memory.storage';
import { StorageInterface } from '../../core/interfaces/storage.interface';
import {
  SubdomainRegistrationRequest,
  ChallengeRequest,
  SignatureVerificationRequest
} from '../../core/models';

export interface ExpressServerConfig {
  port?: number;
  storage?: StorageInterface;
  cors?: {
    origin?: string | string[];
    credentials?: boolean;
  };
  verification?: {
    challengeExpiryMinutes?: number;
    rateLimitWindowMinutes?: number;
    maxRequestsPerWindow?: number;
    debug?: boolean;
  };
}

export class SubdomainVerifierServer {
  private app: express.Application;
  private server: any;
  private verificationService: VerificationService;
  private config: Required<ExpressServerConfig>;

  constructor(config: ExpressServerConfig = {}) {
    this.config = {
      port: config.port ?? 3000,
      storage: config.storage ?? new MemoryStorage(),
      cors: {
        origin: config.cors?.origin ?? '*',
        credentials: config.cors?.credentials ?? false
      },
      verification: {
        challengeExpiryMinutes: config.verification?.challengeExpiryMinutes ?? 5,
        rateLimitWindowMinutes: config.verification?.rateLimitWindowMinutes ?? 15,
        maxRequestsPerWindow: config.verification?.maxRequestsPerWindow ?? 100,
        debug: config.verification?.debug ?? false
      }
    };

    this.app = express();
    this.verificationService = new VerificationService(
      this.config.storage,
      this.config.verification
    );

    this.setupMiddleware();
    this.setupRoutes();
  }

  private setupMiddleware(): void {
    // CORS
    this.app.use(cors(this.config.cors));

    // JSON parsing
    this.app.use(express.json({ limit: '10mb' }));

    // Request logging
    if (this.config.verification.debug) {
      this.app.use((req, res, next) => {
        console.log(`${new Date().toISOString()} ${req.method} ${req.path}`);
        next();
      });
    }

    // Error handling
    this.app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
      console.error('Server error:', err);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
        timestamp: new Date().toISOString()
      });
    });
  }

  private setupRoutes(): void {
    // Health check
    this.app.get('/health', async (req, res) => {
      const healthy = await this.config.storage.health();
      res.json({
        status: 'ok',
        healthy,
        timestamp: new Date().toISOString(),
        version: '1.0.0'
      });
    });

    // API documentation
    this.app.get('/api/v1', (req, res) => {
      res.json({
        name: 'Subdomain Verifier API',
        version: '1.0.0',
        description: 'Cryptographic subdomain verification service',
        endpoints: {
          'POST /api/v1/subdomain/register': 'Register a new subdomain',
          'POST /api/v1/subdomain/challenge': 'Create verification challenge',
          'POST /api/v1/subdomain/verify': 'Verify cryptographic signature',
          'POST /api/v1/subdomain/revoke': 'Revoke a subdomain',
          'GET /api/v1/subdomain/status/:hash': 'Get subdomain status',
          'GET /health': 'Service health check'
        }
      });
    });

    // Register subdomain
    this.app.post('/api/v1/subdomain/register', async (req, res) => {
      try {
        const result = await this.verificationService.register(req.body as SubdomainRegistrationRequest);
        res.status(result.success ? 200 : 400).json(result);
      } catch (error) {
        res.status(500).json({
          success: false,
          error: 'Registration failed',
          timestamp: new Date().toISOString()
        });
      }
    });

    // Create challenge
    this.app.post('/api/v1/subdomain/challenge', async (req, res) => {
      try {
        const result = await this.verificationService.createChallenge(req.body as ChallengeRequest);
        res.status(result.success ? 200 : 400).json(result);
      } catch (error) {
        res.status(500).json({
          success: false,
          error: 'Challenge creation failed',
          timestamp: new Date().toISOString()
        });
      }
    });

    // Verify signature
    this.app.post('/api/v1/subdomain/verify', async (req, res) => {
      try {
        const result = await this.verificationService.verifySignature(req.body as SignatureVerificationRequest);
        res.status(result.verified ? 200 : 400).json(result);
      } catch (error) {
        res.status(500).json({
          verified: false,
          error: 'Verification failed',
          timestamp: new Date().toISOString()
        });
      }
    });

    // Revoke subdomain
    this.app.post('/api/v1/subdomain/revoke', async (req, res) => {
      try {
        const { subdomainHash, userId } = req.body;
        if (!subdomainHash || !userId) {
          return res.status(400).json({
            success: false,
            error: 'Missing subdomainHash or userId'
          });
        }
        const result = await this.verificationService.revoke(subdomainHash, userId);
        res.status(result.success ? 200 : 400).json(result);
      } catch (error) {
        res.status(500).json({
          success: false,
          error: 'Revocation failed',
          timestamp: new Date().toISOString()
        });
      }
    });

    // Get subdomain status
    this.app.get('/api/v1/subdomain/status/:hash', async (req, res) => {
      try {
        const result = await this.verificationService.getStatus(req.params.hash);
        res.json(result);
      } catch (error) {
        res.status(500).json({
          exists: false,
          error: 'Status check failed'
        });
      }
    });

    // 404 handler
    this.app.use('*', (req, res) => {
      res.status(404).json({
        error: 'Not found',
        path: req.originalUrl,
        method: req.method
      });
    });
  }

  /**
   * Start the server
   */
  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = this.app.listen(this.config.port, () => {
        console.log(`🚀 Subdomain Verifier Server running on port ${this.config.port}`);
        console.log(`📊 Health check: http://localhost:${this.config.port}/health`);
        console.log(`📚 API docs: http://localhost:${this.config.port}/api/v1`);
        resolve();
      });

      this.server.on('error', reject);
    });
  }

  /**
   * Stop the server
   */
  async stop(): Promise<void> {
    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => {
          console.log('🛑 Subdomain Verifier Server stopped');
          resolve();
        });
      } else {
        resolve();
      }
    });
  }

  /**
   * Get Express app instance (for testing)
   */
  getApp(): express.Application {
    return this.app;
  }
}

/**
 * Simple standalone server for quick deployment
 */
export async function createServer(config?: ExpressServerConfig): Promise<SubdomainVerifierServer> {
  const server = new SubdomainVerifierServer(config);
  await server.start();
  return server;
}

// CLI entry point if run directly
if (require.main === module) {
  const port = process.env.PORT ? parseInt(process.env.PORT) : 3000;
  const debug = process.env.DEBUG === 'true';

  createServer({
    port,
    verification: { debug }
  }).catch(console.error);
}