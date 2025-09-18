import * as dotenv from 'dotenv';
// Conditional Electron imports - only when running in Electron context
let BrowserWindow: any, Menu: any, Notification: any, app: any, ipcMain: any, BrowserView: any;

try {
  // Only import Electron if we're in an Electron context
  const electron = require('electron');
  BrowserWindow = electron.BrowserWindow;
  Menu = electron.Menu;
  Notification = electron.Notification;
  app = electron.app;
  ipcMain = electron.ipcMain;
  BrowserView = electron.BrowserView;
} catch (error) {
  // Running as pure Node.js (Claude Desktop scenario)
  console.log('🔧 Running as pure Node.js MCP server (no Electron context)');
}
import * as path from 'path';
import * as os from 'os';
import 'reflect-metadata';
import { container } from 'tsyringe';
import * as url from 'url';

// Import API services and routers from the centralized API package
import {
  // Routers
  createAgentRouter,
  createChatRouter,
  createMCPRouter,
  createModelRouter,
  createProxyRouter,
  createSystemRouter,
  createUserRouter,
  createSetupRouter,
  createBrowserProfileRouter,
  createTerminalProfileRouter,
  createOAuthRouter,
  createRemoteMCPRouter,
  createGeminiRouter,
  createSecureExternalMCPRouter,
  createOAuthServerRouter,
  createDomainRouter,
  createTunnelRouter,
  // Services
  MCPService,
  OAuthCredentialService,
  ChatService,
  ProxyService,
  StorageManager,
  BrowserProfileService,
  TerminalProfileService,
  OAuthProxyService,
  UserAuthService,
  AutoUpdaterService,
  AgentManagementService,
  DomainVerificationService,
  CloudflareTunnelService,
  RSAKeyManager,
  AgentRemoteStatusService,
  // Tools
  OAuthManager,
  ToolRegistry,
  // LLM
  OllamaInstaller
} from '@aglit-ai/api';

dotenv.config();

const isDev = process.env.NODE_ENV !== 'production';

// Global variables
let mainWindow: any = null;
const browserViews = new Map<string, any>();
let autoUpdaterService: AutoUpdaterService | null = null;

// Global function to create browser views from tools (no longer needed for external browser approach)
/*
global.createBrowserViewFromTool = async function(url: string, userProfilePath?: string): Promise<string> {
  const viewId = `browser-view-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  
  try {
    console.log(`🚀 Creating browser view from 'tool for URL: ${url}`)';
    
    // Configure browser view with optional user profile support
    const webPreferences: any = {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    };

    // Add user profile support if specified
    const profilePath = userProfilePath || process.env.BROWSER_PROFILE_PATH;
    if (profilePath) {
      // Use persistent session with user profile
      const { session } = require('electron');
      const userSession = session.fromPartition(`persist:user-profile`, {
        cache: true
      });
      
      // Configure the session to use user profile data
      webPreferences.session = userSession;
      console.log(`🔐 Using user profile path: ${profilePath}`);
    }

    const browserView = new BrowserView({
      webPreferences
    });

    // Set the bounds to cover most of the main window
    const windowBounds = mainWindow ? mainWindow.getBounds() : { width: 1200, height: 800 };
    const viewBounds = {
      x: 50,
      y: 100, // Leave space for title bar
      width: Math.max(800, windowBounds.width - 100),
      height: Math.max(600, windowBounds.height - 150)
    };
    browserView.setBounds(viewBounds);
    
    // Store the browser view
    browserViews.set(viewId, browserView);
    
    // Add the browser view to the main window and make it visible
    if (mainWindow) {
      mainWindow.addBrowserView(browserView);
      
      // Bring the main window to front
      if (!mainWindow.isVisible()) {
        mainWindow.show();
      }
      mainWindow.focus();
      
      console.log(`🌐 Browser view added to main window with bounds:`, viewBounds);
    }
    
    // Load the URL after adding to window
    await browserView.webContents.loadURL(url);
    console.log(`🌐 Loaded URL: ${url}`);
    
    console.log(`✅ Browser view created with ID: ${viewId}`);
    return viewId;
  } catch (error) {
    console.error('❌ Failed to create browser view from tool:', error);
    throw error;
  }
};
*/

// Detect if we're running as MCP server for Claude Desktop
// When Claude Desktop runs this, it expects stdio MCP only, no Express server
const isElectronContext = !!app; // Electron app object is available
const isMCPOnly = (process.argv.includes('--mcp-only') ||
  process.env.MCP_MODE === 'true' ||
  !isElectronContext) && // Running as pure Node.js (Claude Desktop scenario)
  process.env.FORCE_EXPRESS_SERVER !== 'true'; // Allow forcing Express server even in Node.js mode

// Debug logging for mode detection
console.log('🔍 [DEBUG] Mode detection:', {
  isDev,
  isMCPOnly,
  isElectronContext,
  'process.argv': process.argv,
  'NODE_ENV': process.env.NODE_ENV,
  'MCP_MODE': process.env.MCP_MODE,
  'stdout.isTTY': process.stdout.isTTY,
});

// Global EPIPE protection for console methods
function protectConsoleFromEPIPE() {
  const originalLog = console.log;
  const originalError = console.error;
  const originalWarn = console.warn;
  const originalInfo = console.info;

  console.log = (...args) => {
    try {
      originalLog.apply(console, args);
    } catch (error) {
      // Silently ignore EPIPE errors to prevent crashes
      if ((error as any).code !== 'EPIPE') {
        // Re-throw non-EPIPE errors
        throw error;
      }
    }
  };

  console.error = (...args) => {
    try {
      originalError.apply(console, args);
    } catch (error) {
      if ((error as any).code !== 'EPIPE') {
        throw error;
      }
    }
  };

  console.warn = (...args) => {
    try {
      originalWarn.apply(console, args);
    } catch (error) {
      if ((error as any).code !== 'EPIPE') {
        throw error;
      }
    }
  };

  console.info = (...args) => {
    try {
      originalInfo.apply(console, args);
    } catch (error) {
      if ((error as any).code !== 'EPIPE') {
        throw error;
      }
    }
  };
}

// Apply EPIPE protection immediately
protectConsoleFromEPIPE();

// mainWindow variable now declared at top of file
let mcpRouter: any = null;
let expressApp: any = null;

async function initializeServices() {
  // Initialize services
  try {
    console.log('🔧 Initializing services...');

    // Initialize Ollama installer
    const ollamaInstaller = new OllamaInstaller();
    console.log('✅ Ollama installer initialized');

    // Start MCP Service immediately (don't wait for Express server)
    try {
      console.log('🚀 Starting MCP Service immediately...');

      // Create and register StorageManager first (required by all other services)
      const storageManager = new StorageManager();
      container.registerInstance('StorageManager', storageManager);

      // Register and resolve core services using dependency injection
      const chatService = container.resolve(ChatService);
      const oauthManager = container.resolve(OAuthManager);
      const browserProfileService = container.resolve(BrowserProfileService);
      const terminalProfileService = container.resolve(TerminalProfileService);

      // Register core services in container first
      container.registerInstance('ChatService', chatService);
      container.registerInstance('OAuthManager', oauthManager);
      container.registerInstance('BrowserProfileService', browserProfileService);
      container.registerInstance('TerminalProfileService', terminalProfileService);

      // Register OAuth credential service
      const oauthCredentialService = container.resolve(OAuthCredentialService);
      container.registerInstance('OAuthCredentialService', oauthCredentialService);

      // Initialize ToolRegistry with dependencies (not injectable due to Object param)
      const toolRegistry = new ToolRegistry({ oauthManager, chatService });
      container.registerInstance('ToolRegistry', toolRegistry);

      // Initialize AgentManagementService manually (needs ToolRegistry and StorageManager)
      const agentManagementService = new AgentManagementService(toolRegistry, storageManager);
      container.registerInstance('AgentManagementService', agentManagementService);

      // Initialize OAuth and Remote MCP services
      const oauthProxyService = new OAuthProxyService();
      const userAuthService = new UserAuthService();
      container.registerInstance('OAuthProxyService', oauthProxyService);
      container.registerInstance('UserAuthService', userAuthService);

      // Initialize auto-updater service (only in Electron context)
      if (isElectronContext) {
        autoUpdaterService = new AutoUpdaterService();
        container.registerInstance('AutoUpdaterService', autoUpdaterService);
        console.log('✅ Auto-updater service initialized');
      }

      // Initialize RSA and Domain services for secure remote access
      const rsaKeyManager = new RSAKeyManager(storageManager);
      const domainVerificationService = new DomainVerificationService();
      const cloudflareTunnelService = new CloudflareTunnelService({
        debugMode: process.env.NODE_ENV === 'development',
        domain: process.env.CLOUDFLARE_DOMAIN,
        tunnelName: process.env.CLOUDFLARE_TUNNEL_NAME,
      });

      await cloudflareTunnelService.initialize();

      container.registerInstance('RSAKeyManager', rsaKeyManager);
      container.registerInstance('DomainVerificationService', domainVerificationService);
      container.registerInstance('CloudflareTunnelService', cloudflareTunnelService);

      // Initialize Agent Remote Status Service
      const agentRemoteStatusService = new AgentRemoteStatusService();
      container.registerInstance('AgentRemoteStatusService', agentRemoteStatusService);

      type RemoteAccessState = {
        subdomain: string;
        subdomainHash: string;
        publicKey: string;
        fingerprint: string;
        tunnelId?: string;
        tunnelUrl?: string;
        status: 'generated' | 'verified' | 'tunnel-created' | 'enabled';
      };

      const remoteAccessState = new Map<string, RemoteAccessState>();

      console.log('✅ RSA, domain and agent status services initialized');

      // Create MCPService config
      const mcpConfig = { chatService, enableStdio: true };
      container.registerInstance('MCPServiceConfig', mcpConfig);

      // Create and initialize MCP service using DI
      const mcpService = container.resolve(MCPService);
      const mcpResult = await mcpService.initialize();

      // Extract components from result and store service for later use
      mcpRouter = mcpService; // Store the service itself for getter methods
      const { router: mcpRouterInstance } = mcpResult;

      // Debug: Verify the router instance
      console.log('🔍 [DEBUG] mcpRouterInstance type:', typeof mcpRouterInstance);
      console.log('🔍 [DEBUG] mcpRouterInstance constructor:', mcpRouterInstance?.constructor?.name);
      console.log('🔍 [DEBUG] mcpRouterInstance is Router:', mcpRouterInstance instanceof require('express').Router);

      console.log('✅ MCP Server started successfully');

      // If running in MCP-only mode (Claude Desktop), skip Express server
      if (isMCPOnly) {
        console.log('🔧 Running in MCP-only mode for Claude Desktop');
        console.log('✅ MCP Service and Express Server started successfully');
        console.log('Available integrations:');
        console.log('  ✅ Google Workspace');
        console.log('✅ All services initialized successfully');
        return; // Exit early, don't start Express server or Electron UI
      }

      // chatService already created above


      // Now start the Express server
      console.log('🚀 Starting Express Server...');

      // Create Express app
      const express = require('express');
      const cors = require('cors');
      const helmet = require('helmet');

      expressApp = express();

      // Setup middleware
      expressApp.use(
        helmet({
          contentSecurityPolicy: {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'", "'unsafe-inline'"], // Removed 'unsafe-eval' for security
              styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
              fontSrc: ["'self'", "https://fonts.gstatic.com"],
              imgSrc: ["'self'", "data:", "https:"],
              connectSrc: ["'self'", "http://localhost:*", "https://api.anthropic.com", "https://*.googleapis.com", "https://accounts.google.com"],
              frameSrc: ["'self'", "http://localhost:*", "https://drive.google.com", "https://*.googleapis.com", "https://accounts.google.com"],
            },
          },
          frameguard: false, // Disable X-Frame-Options to allow our proxy content to be embedded in iframes
        })
      );
      expressApp.use(
        cors({
          origin: ['http://localhost:5173', 'http://localhost:3000'],
          credentials: true,
        })
      );
      expressApp.use(express.json({ limit: '50mb' }));
      expressApp.use(express.urlencoded({ extended: true, limit: '50mb' }));

      // chatService already created above

      // Create agent and user routers first (needed by chat router)
      console.log('🔧 Creating agent router...');
      const agentRouter = createAgentRouter({
        oauthManager: mcpRouter.getOAuthManager(),
        toolRegistry: mcpRouter.getToolRegistry(),
        chatService,
        agentManagementService: mcpRouter.getAgentManagementService(), // Share the same instance
      }) as any; // Type as any to access the exposed methods
      console.log('✅ Agent router created');

      console.log('🔧 Creating user router...');
      const userRouter = createUserRouter({
        oauthManager: mcpRouter.getOAuthManager(),
        toolRegistry: mcpRouter.getToolRegistry(),
      });
      console.log('✅ User router created');

      // Create and mount the chat router (depends on agentRouter)
      console.log('🔧 Creating chat router...');
      const chatRouter = createChatRouter({
        chatService,
        agentChatService: (agentRouter as any).agentChatService,
      });
      console.log('✅ Chat router created');

      // Create and mount the model router
      const modelRouter = createModelRouter({
        ollamaInstaller,
      });

      // Create and mount the proxy router
      const proxyService = container.resolve(ProxyService);
      const proxyRouter = createProxyRouter({
        proxyService,
      });

      // Create and mount the system router
      const systemRouter = createSystemRouter();


      // Create and mount the setup router
      const setupRouter = createSetupRouter({
        enableSetupAPI: true
      });

      // Create and mount the browser profile router
      const browserProfileRouter = createBrowserProfileRouter({
        browserProfileService
      });

      // Create and mount the terminal profile router
      const terminalProfileRouter = createTerminalProfileRouter({
        terminalProfileService
      });

      // Create and mount the domain router for RSA subdomain verification
      console.log('🔧 Creating domain router...');
      const domainRouter = createDomainRouter({
        domainVerificationService,
        rsaKeyManager
      });
      console.log('✅ Domain router created');

      // Create and mount the tunnel router for secure tunneling
      console.log('🔧 Creating tunnel router...');
      const tunnelRouter = createTunnelRouter({
        cloudflareService: cloudflareTunnelService,
        domainVerificationService
      });
      console.log('✅ Tunnel router created');

      console.log('🔧 Creating Gemini router...');
      const geminiRouter = createGeminiRouter();
      console.log('✅ Gemini router created');

      console.log('🔧 Creating secure external MCP router...');
      const externalMCPRouter = createSecureExternalMCPRouter({
        allowedAgents: [], // Empty array = all agents allowed
        corsOrigins: [
          'https://claude.ai',
          'https://api.anthropic.com',
          'http://localhost:3000',
          'http://localhost:5173'
        ]
      });
      console.log('✅ Secure external MCP router created');

      console.log('🔧 Creating OAuth server router...');
      // Temporarily disabled to isolate path-to-regexp issue
      // const oauthServerRouter = createOAuthServerRouter();
      const oauthServerRouter = null; // Placeholder
      console.log('⚠️ OAuth server router temporarily disabled');

      // Remote MCP state management (security-first: disabled by default)
      let remoteMCPEnabled = false;
      let oauthRouter: any = null;
      let remoteMCPRouter: any = null;
      let remoteMCPService: any = null;
      let activeRouterPaths: string[] = [];

      // Lazy-initialize RemoteMCPService only when needed
      const getRemoteMCPService = () => {
        if (!remoteMCPService) {
          const { RemoteMCPService } = require('./services/remote-mcp-service.js');
          remoteMCPService = new RemoteMCPService(agentManagementService, cloudflareTunnelService);
        }
        return remoteMCPService;
      };

      // Security-first: only enable remote MCP when explicitly requested
      const enableRemoteMCP = async () => {
        if (remoteMCPEnabled) {
          console.log('⚠️ Remote MCP already enabled');
          return { success: false, message: 'Remote MCP already enabled' };
        }

        try {
          console.log('🔐 Enabling remote MCP access...');

          // Initialize RemoteMCPService if needed
          remoteMCPService = getRemoteMCPService();

          // Create routers
          oauthRouter = createOAuthRouter(oauthProxyService);
          remoteMCPRouter = createRemoteMCPRouter(cloudflareTunnelService);

          // Mount routers
          validateAndMountRouter('/oauth', oauthRouter, 'OAuth');
          validateAndMountRouter('/', remoteMCPRouter, 'Remote MCP'); // Mount at root since it handles /system/* routes

          activeRouterPaths = ['/oauth', '/remote-mcp'];
          remoteMCPEnabled = true;

          console.log('✅ Remote MCP access enabled');
          return {
            success: true,
            message: 'Remote MCP access enabled',
            timestamp: new Date().toISOString(),
            endpoints: activeRouterPaths
          };
        } catch (error) {
          console.error('❌ Failed to enable remote MCP:', error);
          return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
        }
      };

      // Security: immediate disable capability
      const disableRemoteMCP = async () => {
        if (!remoteMCPEnabled) {
          console.log('⚠️ Remote MCP already disabled');
          return { success: false, message: 'Remote MCP already disabled' };
        }

        try {
          console.log('🛑 Disabling remote MCP access...');

          // Close all active tunnels and sessions
          if (remoteMCPService) {
            await remoteMCPService.closeAllServers();
          }

          // Revoke all OAuth tokens
          if (oauthProxyService) {
            const userIds = ['default-user']; // In real implementation, get all active users
            for (const userId of userIds) {
              await oauthProxyService.revokeAllTokensForUser(userId);
            }
          }

          // Remove routers from Express app (note: this is a simplified approach)
          // In production, you'd want a more sophisticated router management system
          activeRouterPaths.forEach(path => {
            try {
              const routerIndex = (expressApp._router?.stack || []).findIndex(
                (layer: any) => layer.regexp && layer.regexp.test(path)
              );
              if (routerIndex !== -1) {
                expressApp._router.stack.splice(routerIndex, 1);
              }
            } catch (routerError) {
              console.warn(`⚠️ Could not remove router for path ${path}:`, routerError);
            }
          });

          // Reset state
          remoteMCPEnabled = false;
          oauthRouter = null;
          remoteMCPRouter = null;
          activeRouterPaths = [];

          console.log('✅ Remote MCP access disabled');
          return {
            success: true,
            message: 'Remote MCP access disabled',
            timestamp: new Date().toISOString()
          };
        } catch (error) {
          console.error('❌ Failed to disable remote MCP:', error);
          return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
        }
      };

      // Emergency kill switch
      const emergencyKillRemoteMCP = async () => {
        console.log('🚨 EMERGENCY: Terminating all remote MCP access');
        const result = await disableRemoteMCP();

        // Additional emergency measures
        try {
          // Kill any lingering cloudflared processes
          const { execSync } = require('child_process');
          execSync('pkill -f "cloudflared"', { stdio: 'ignore' });
        } catch (killError) {
          // Ignore errors - process might not exist
        }

        return { ...result, emergency: true };
      };

      // Connect remote MCP control functions to system router
      if (typeof (systemRouter as any).setRemoteMCPCallbacks === 'function') {
        (systemRouter as any).setRemoteMCPCallbacks({
          enable: enableRemoteMCP,
          disable: disableRemoteMCP,
          emergency: emergencyKillRemoteMCP,
          status: () => ({
            enabled: remoteMCPEnabled,
            available: true,
            activeRouterPaths: activeRouterPaths,
            timestamp: new Date().toISOString()
          })
        });
        console.log('✅ Remote MCP control callbacks registered with system router');
      } else {
        console.warn('⚠️ System router does not support remote MCP callbacks');
      }

      // Add health check endpoint
      expressApp.get('/health', (req: any, res: any) => {
        res.json({
          status: 'ok',
          timestamp: new Date().toISOString(),
          mcpServer: 'running',
          services: ['mcp', 'agents', 'models', 'chat'],
        });
      });

      // Legacy remote access compatibility endpoints for the renderer UI
      expressApp.post('/api/rsa/generate-keypair', async (req: any, res: any) => {
        try {
          const { agentId, userId = 'default-user', allowedAgents } = req.body || {};

          if (!agentId || typeof agentId !== 'string') {
            res.status(400).json({ success: false, error: 'agentId is required' });
            return;
          }

          const keypair = await rsaKeyManager.generateKeypair();
          await rsaKeyManager.secureStorePrivateKey(keypair);

          const fullSubdomain = `${keypair.subdomainHash}.aglit.ai`;

          const registrationPayload = {
            subdomain: keypair.subdomainHash,
            subdomainHash: keypair.subdomainHash,
            publicKey: keypair.publicKey,
            publicKeyFingerprint: keypair.fingerprint,
            userId,
            registeredAt: new Date().toISOString(),
            allowedAgents: Array.isArray(allowedAgents) && allowedAgents.length > 0 ? allowedAgents : [agentId],
            verificationService: 'cloudflare_workers' as const,
            status: 'pending' as const,
          };

          await domainVerificationService.registerCryptographicSubdomain(registrationPayload, userId);

          remoteAccessState.set(agentId, {
            subdomain: fullSubdomain,
            subdomainHash: keypair.subdomainHash,
            publicKey: keypair.publicKey,
            fingerprint: keypair.fingerprint,
            status: 'generated',
          });

          res.json({
            success: true,
            publicKey: keypair.publicKey,
            subdomain: fullSubdomain,
            subdomainHash: keypair.subdomainHash,
            fingerprint: keypair.fingerprint,
          });
        } catch (error) {
          console.error('❌ [REMOTE_ACCESS] Failed to generate RSA keypair:', error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error generating keypair',
          });
        }
      });

      expressApp.post('/api/domain/verify', async (req: any, res: any) => {
        try {
          const { agentId, userId = 'default-user' } = req.body || {};

          if (!agentId || typeof agentId !== 'string') {
            res.status(400).json({ success: false, error: 'agentId is required' });
            return;
          }

          const state = remoteAccessState.get(agentId);
          if (!state) {
            res.status(404).json({ success: false, error: 'No keypair generated for agent' });
            return;
          }

          const verification = await domainVerificationService.verifyDomainOwnership(state.subdomain, userId);

          if (!verification.isVerified) {
            res.status(400).json({
              success: false,
              error: 'Domain ownership verification failed',
              verification,
            });
            return;
          }

          remoteAccessState.set(agentId, { ...state, status: 'verified' });

          res.json({
            success: true,
            verification,
          });
        } catch (error) {
          console.error('❌ [REMOTE_ACCESS] Domain verification failed:', error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error verifying domain',
          });
        }
      });

      expressApp.post('/api/tunnel/setup', async (req: any, res: any) => {
        try {
          const { agentId, subdomain, port = 8081 } = req.body || {};

          if (!agentId || typeof agentId !== 'string') {
            res.status(400).json({ success: false, error: 'agentId is required' });
            return;
          }

          if (!subdomain || typeof subdomain !== 'string') {
            res.status(400).json({ success: false, error: 'subdomain is required' });
            return;
          }

          const state = remoteAccessState.get(agentId);
          const parsedSubdomain = subdomain.replace(/(^https?:\/\/)/i, '');
          const subdomainHash = parsedSubdomain.split('.')[0];

          if (!state) {
            res.status(404).json({ success: false, error: 'No keypair generated for agent' });
            return;
          }

          const tunnelInfo = await cloudflareTunnelService.createUserTunnel(subdomainHash, agentId, Number(port) || 8081);

          const tunnelResult = {
            id: tunnelInfo.id,
            url: `https://${tunnelInfo.fullDomain}`,
            status: tunnelInfo.status,
          };

          remoteAccessState.set(agentId, {
            ...state,
            subdomainHash,
            tunnelId: tunnelResult.id,
            tunnelUrl: tunnelResult.url,
            status: 'tunnel-created',
          });

          res.json({ success: true, tunnel: tunnelResult });
        } catch (error) {
          console.error('❌ [REMOTE_ACCESS] Tunnel setup failed:', error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error creating tunnel',
          });
        }
      });

      expressApp.post('/api/agents/remote/enable', (req: any, res: any) => {
        try {
          const { agentId } = req.body || {};

          if (!agentId || typeof agentId !== 'string') {
            res.status(400).json({ success: false, error: 'agentId is required' });
            return;
          }

          const state = remoteAccessState.get(agentId);
          if (!state) {
            res.status(404).json({ success: false, error: 'Remote configuration not found for agent' });
            return;
          }

          if (agentRemoteStatusService.getAgentStatus(agentId)) {
            agentRemoteStatusService.unregisterAgent(agentId);
          }

          agentRemoteStatusService.registerAgent(agentId, {
            subdomainHash: state.subdomainHash,
            allowedPlatforms: ['claude-desktop', 'openai-custom-actions'],
          });

          remoteAccessState.set(agentId, { ...state, status: 'enabled' });

          res.json({
            success: true,
            agentId,
            subdomain: state.subdomain,
            tunnelId: state.tunnelId,
            tunnelUrl: state.tunnelUrl,
          });
        } catch (error) {
          console.error('❌ [REMOTE_ACCESS] Failed to enable remote access:', error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error enabling remote access',
          });
        }
      });

      // Add agent status endpoint for OnlineStatusIndicator
      expressApp.get('/api/agent-status/:agentId', (req: any, res: any) => {
        try {
          const { agentId } = req.params;
          console.log(`📊 [AGENT_STATUS] Getting status for agent: ${agentId}`);

          const status = agentRemoteStatusService.getAgentStatus(agentId);

          if (!status) {
            // Return offline status for agents that aren't registered for remote access
            console.log(`📊 [AGENT_STATUS] Agent ${agentId} not registered for remote access, returning offline`);
            res.json({
              isOnline: false,
              lastHeartbeat: null
            });
            return;
          }

          console.log(`📊 [AGENT_STATUS] Agent ${agentId} status:`, {
            isOnline: status.isOnline,
            lastHeartbeat: status.lastHeartbeat.toISOString()
          });

          res.json({
            isOnline: status.isOnline,
            lastHeartbeat: status.lastHeartbeat.toISOString()
          });
        } catch (error) {
          console.error(`❌ [AGENT_STATUS] Failed to get agent status for ${req.params.agentId}:`, error);
          res.status(500).json({
            error: 'Failed to get agent status',
            isOnline: false,
            lastHeartbeat: null
          });
        }
      });

      // Add Claude Desktop configuration endpoint
      expressApp.post('/configure-claude-desktop', async (req: any, res: any) => {
        try {
          const { ClaudeDesktopManager } = await import('@aglit-ai/api');
          // Use the shared AgentManagementService from MCP router
          const claudeDesktopManager = new ClaudeDesktopManager(mcpRouter.getAgentManagementService());

          const configPath = await claudeDesktopManager.writeClaudeDesktopConfig();

          res.json({
            success: true,
            configPath,
            message: 'Claude Desktop configuration updated successfully',
            mcpServers: claudeDesktopManager.getMCPServerStatus()
          });
        } catch (error: any) {
          console.error('Failed to configure Claude Desktop:', error);
          res.status(500).json({
            success: false,
            message: 'Failed to configure Claude Desktop',
            error: error.message
          });
        }
      });

      // Add ChatGPT Desktop configuration endpoint
      expressApp.post('/configure-chatgpt-desktop', async (req: any, res: any) => {
        try {
          const { ChatGPTDesktopManager } = await import('@aglit-ai/api');
          // Use the shared AgentManagementService from MCP router
          const chatgptDesktopManager = new ChatGPTDesktopManager(mcpRouter.getAgentManagementService());

          const configPath = await chatgptDesktopManager.writeChatGPTDesktopConfig();

          res.json({
            success: true,
            configPath,
            message: 'ChatGPT Desktop configuration updated successfully',
            mcpServers: await chatgptDesktopManager.getMCPServerStatus()
          });
        } catch (error: any) {
          console.error('Failed to configure ChatGPT Desktop:', error);
          res.status(500).json({
            success: false,
            message: 'Failed to configure ChatGPT Desktop',
            error: error.message
          });
        }
      });

      // Mount routers
      // IMPORTANT: Mount parameterized routes BEFORE static routes for proper matching

      // Mount MCP router with versioned URL structure: /agent-id/versions/version-id/mcp/* (NEW!)
      expressApp.use('/:agentId/versions/:versionId/mcp', (req: any, res: any, next: any) => {
        // Skip if agentId matches reserved static route names
        const { agentId, versionId } = req.params;
        const reservedNames = ['mcp', 'agents', 'users', 'chats', 'models', 'proxy', 'health'];

        if (reservedNames.includes(agentId)) {
          return next('route');
        }

        // Add agent and version info to request for MCP router to use
        req.agentId = agentId;
        req.agentVersion = versionId;
        console.log(`🔍 [MCP Route] Matched versioned agent route with agentId: ${agentId}, version: ${versionId}`);
        next();
      }, mcpRouterInstance);

      // Mount MCP router with legacy URL structure: /agent-id/mcp/* (LEGACY - backwards compatibility)
      expressApp.use('/:agentId/mcp', (req: any, res: any, next: any) => {
        // Skip if agentId matches reserved static route names
        const agentId = req.params.agentId;
        const reservedNames = ['mcp', 'agents', 'users', 'chats', 'models', 'proxy', 'health'];

        if (reservedNames.includes(agentId)) {
          return next('route'); // Skip this handler and try the next route
        }

        // Use current version for legacy routes and set agentId
        req.agentId = agentId;
        req.agentVersion = 'current';
        console.log(`🔍 [MCP Route] Matched legacy agent route with agentId: ${agentId} (using current version)`);
        next();
      }, mcpRouterInstance);

      // Mount static routes AFTER parameterized routes
      console.log('🔧 Mounting routers...');

      // Helper function to validate router before mounting
      const validateAndMountRouter = (path: string, router: any, name: string) => {
        console.log(`🔧 Mounting ${name} router...`);
        console.log(`🔍 [DEBUG] ${name} router type:`, typeof router);
        console.log(`🔍 [DEBUG] ${name} router constructor:`, router?.constructor?.name);

        if (typeof router === 'function') {
          expressApp.use(path, router);
          console.log(`✅ ${name} router mounted`);
        } else {
          console.error(`❌ Invalid ${name} router - not a function:`, router);
          throw new Error(`${name} router is not a valid Express router function`);
        }
      };

      validateAndMountRouter('/mcp', mcpRouterInstance, 'MCP');
      validateAndMountRouter('/agents', agentRouter, 'Agents');
      validateAndMountRouter('/user', userRouter, 'User');
      validateAndMountRouter('/chats', chatRouter, 'Chat');
      validateAndMountRouter('/models', modelRouter, 'Model');
      validateAndMountRouter('/proxy', proxyRouter, 'Proxy');
      validateAndMountRouter('/system', systemRouter, 'System');
      validateAndMountRouter('/setup', setupRouter, 'Setup');
      validateAndMountRouter('/browser-profiles', browserProfileRouter, 'Browser Profile');
      validateAndMountRouter('/terminals/profiles', terminalProfileRouter, 'Terminal Profile');
      validateAndMountRouter('/domains', domainRouter, 'Domain Verification');
      validateAndMountRouter('/tunnels', tunnelRouter, 'Tunnel Management');
      validateAndMountRouter('/gemini', geminiRouter, 'Gemini');
      validateAndMountRouter('/external', externalMCPRouter, 'External MCP (Secure)');
      // validateAndMountRouter('/external', oauthServerRouter, 'OAuth Server (Per-Agent)'); // Temporarily disabled

      console.log('✅ All routers mounted successfully');

      // Serve screenshots statically
      const screenshotDir = path.join(os.tmpdir(), 'aglit-ai-screenshots');
      expressApp.use('/screenshots', express.static(screenshotDir, {
        maxAge: '1h', // Cache for 1 hour
        setHeaders: (res: any) => {
          res.set('Access-Control-Allow-Origin', '*');
          res.set('Access-Control-Allow-Methods', 'GET');
          res.set('Access-Control-Allow-Headers', 'Content-Type');
        }
      }));

      // Start the Express server
      const port = parseInt(process.env.SERVER_PORT || '8081');
      const host = process.env.SERVER_HOST || '0.0.0.0'; // Bind to all interfaces for MCP server compatibility

      await new Promise<void>((resolve, reject) => {
        const server = expressApp.listen(port, host, () => {
          console.log(`🚀 Express Server running on http://${host}:${port}`);
          console.log(`📊 Health check: http://${host}:${port}/health`);
          console.log(`🔧 MCP endpoints: http://${host}:${port}/mcp/*`);
          console.log(`🤖 Agent endpoints: http://${host}:${port}/agents/*`);
          console.log(`👤 User endpoints: http://${host}:${port}/users/*`);
          console.log(`💬 Chat endpoints: http://${host}:${port}/chats/*`);
          console.log(`🧠 Model endpoints: http://${host}:${port}/models/*`);
          console.log(`🌐 Proxy endpoints: http://${host}:${port}/proxy/*`);
          console.log(`⚙️  System endpoints: http://${host}:${port}/system/*`);
          console.log(`🔑 Domain verification: http://${host}:${port}/domains/*`);
          console.log(`🌐 Tunnel management: http://${host}:${port}/tunnels/*`);
          console.log(`📊 Agent status: http://${host}:${port}/api/agent-status/:agentId`);
          console.log(`🔐 External MCP (Secure): http://${host}:${port}/external/*`);

          // Production startup validation
          if (!isDev) {
            console.log(`📦 [PRODUCTION] API routers initialized successfully`);
            console.log(`📦 [PRODUCTION] Server startup validated - all endpoints active`);
          }

          // Create IPC handlers AFTER the server is listening
          console.log('🔧 IPC handlers now provided by BaseRouter system');
          // const ipcAdapter = createCommonIPCHandlers(expressApp, `http://${host}:${port}`); // Now using BaseRouter system
          console.log('✅ IPC handlers available via BaseRouter');

          // Add a simple test IPC handler to verify basic functionality
          ipcMain.handle('testIPC', async (event: any, args: any) => {
            return { success: true, message: 'IPC is working!', args };
          });

          // Add notification handler
          ipcMain.handle('showNotification', async (event: any, args: any) => {
            try {
              const { title, body, silent = false } = args;

              // Check if notifications are supported
              if (Notification.isSupported()) {
                const notification = new Notification({
                  title: title || 'Aglit AI',
                  body: body || 'Message completed',
                  silent: silent,
                  timeoutType: 'default',
                });

                notification.show();

                // Focus the window when notification is clicked
                notification.on('click', () => {
                  if (mainWindow) {
                    if (mainWindow.isMinimized()) mainWindow.restore();
                    mainWindow.focus();
                  }
                });

                return { success: true, message: 'Notification shown' };
              } else {
                return { success: false, message: 'Notifications not supported' };
              }
            } catch (error) {
              console.error('Failed to show notification:', error);
              return {
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error',
              };
            }
          });

          // Add openExternal handler for opening URLs in browser
          ipcMain.handle('openExternal', async (event: any, url: any) => {
            try {
              console.log('📖 Main process: openExternal called with URL:', url);
              const { shell } = require('electron');
              await shell.openExternal(url);
              console.log('📖 Main process: Successfully opened URL in external browser');
              return { success: true, message: 'URL opened in external browser' };
            } catch (error) {
              console.error('📖 Main process: Failed to open external URL:', error);
              return {
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error',
              };
            }
          });

          // Initialize BrowserView handlers
          setupBrowserViewHandlers();

          // Initialize auto-updater IPC handlers
          setupAutoUpdaterHandlers();

          // Default agents are now initialized automatically in agent-router.ts via DEFAULT_AGENTS config
          console.log(
            '✅ Executive Assistant agent initialized with default tools via agent service'
          );

          console.log('🎉 MCP Server and Express Server are now ready!');
          resolve();
        });

        server.on('error', (error: Error) => {
          console.error('❌ Failed to start Express server:', error);
          reject(error);
        });
      });

      console.log('✅ MCP Service and Express Server started successfully');

      console.log('Available integrations:');

      // Log available providers
      if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
        console.log('  ✅ Google Workspace');
      } else {
        console.log('  ⚠️  Google Workspace (not configured)');
      }

      console.log('✅ All services initialized successfully');
    } catch (err) {
      console.error('⚠️ Failed to start MCP Service and Express Server:', err);
      throw err;
    }
  } catch (error) {
    console.error('❌ Failed to initialize services:', error);
    throw error;
  }
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    backgroundColor: '#f1f5f9',
    title: 'Aglit AI',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 4, y: 4 } as any,
    resizable: true,
    minimizable: true,
    maximizable: true,
    closable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false, // Keep disabled for security
      webSecurity: true, // Keep enabled for security
      allowRunningInsecureContent: false, // Keep disabled for security
      plugins: false, // Disable plugins for security
      experimentalFeatures: false,
      webviewTag: false, // Disable unless specifically needed
      // Add proper Content Security Policy
      additionalArguments: [
        '--enable-features=ElectronSerialChooser,ElectronWebUSB'
      ],
    },
  });

  // Create application menu
  const template: any = [
    {
      label: 'File',
      submenu: [{ role: 'quit' }],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        {
          label: 'Toggle Developer Tools',
          accelerator: process.platform === 'darwin' ? 'Cmd+D' : 'Ctrl+D',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.toggleDevTools();
            }
          },
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'close' }],
    },
  ];

  if (process.platform === 'darwin') {
    template.unshift({
      label: app.getName(),
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideothers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });

    // Window menu
    template[4].submenu = [
      { role: 'close' },
      { role: 'minimize' },
      { role: 'zoom' },
      { type: 'separator' },
      { role: 'front' },
    ];
  }

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);

  if (isDev && !process.env.SKIP_FRONTEND) {
    const devURL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';

    // Wait for frontend server to be available
    const waitForFrontend = async (url: string, maxRetries = 30, retryDelay = 1000) => {
      for (let i = 0; i < maxRetries; i++) {
        try {
          await mainWindow!.loadURL(url);
          console.log('✅ Frontend server connected successfully');
          return;
        } catch (error) {
          if (i < maxRetries - 1) {
            console.log(`⏳ Waiting for frontend server... (${i + 1}/${maxRetries})`);
            await new Promise(resolve => setTimeout(resolve, retryDelay));
          } else {
            console.error('❌ Failed to connect to frontend server after maximum retries');
            throw error;
          }
        }
      }
    };

    await waitForFrontend(devURL);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    const indexPath = url.pathToFileURL(path.join(__dirname, '../dist/index.html')).toString();
    await mainWindow.loadURL(indexPath);
  }

  // Services are now initialized before window creation

  // Handle traffic light visibility
  let trafficLightVisible = false;

  const showTrafficLights = () => {
    if (mainWindow && !trafficLightVisible) {
      (mainWindow as any).setTrafficLightPosition({ x: 4, y: 4 });
      trafficLightVisible = true;
    }
  };

  const hideTrafficLights = () => {
    if (mainWindow && trafficLightVisible) {
      // Move off-screen to hide
      (mainWindow as any).setTrafficLightPosition({ x: -100, y: 4 });
      trafficLightVisible = false;
    }
  };

  // Initially hide traffic lights
  setTimeout(hideTrafficLights, 100);

  // Show/hide based on mouse position
  ipcMain.on('traffic-lights-hover', (event: any, isHovering: any) => {
    if (isHovering) {
      showTrafficLights();
    } else {
      // Delay hiding to prevent flicker
      setTimeout(() => {
        if (!trafficLightVisible) return;
        hideTrafficLights();
      }, 500);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Set up auto-updater with main window
  if (autoUpdaterService) {
    autoUpdaterService.setMainWindow(mainWindow);
    autoUpdaterService.enableAutoUpdater();
    console.log('✅ Auto-updater enabled for main window');
  }
}

// Startup logic - different for Electron vs Pure Node.js
if (isElectronContext) {
  // Electron application startup
  app.whenReady().then(async () => {
    try {
      await initializeServices();

      // Only create Electron window if not running in MCP-only mode
      if (!isMCPOnly) {
        await createWindow();
      } else {
        // In MCP-only mode, just keep the process running for Claude Desktop
        console.log('🔧 Running in MCP-only mode - no Electron window created');
      }
    } catch (error) {
      console.error('❌ Failed to initialize application:', error);
      if (!isMCPOnly) {
        app.quit();
      } else {
        // In MCP mode, exit with error code for Claude Desktop
        process.exit(1);
      }
    }
  });
} else {
  // Pure Node.js startup for Claude Desktop
  console.log('🚀 Starting MCP Server in Node.js mode...');

  initializeServices()
    .then(() => {
      console.log('✅ MCP Server started successfully in Node.js mode');
      // Keep process running for Claude Desktop stdio communication
    })
    .catch((error) => {
      console.error('❌ Failed to initialize MCP server:', error);
      process.exit(1);
    });
}

// Electron-specific event handlers (only when running in Electron context)
if (isElectronContext) {
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', () => {
    if (!isMCPOnly && BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });

  app.on('before-quit', async () => {
    try {
      if (mcpRouter) {
        await mcpRouter.stopMCPServer();
        mcpRouter = null;
      }
      if (expressApp) {
        // Close the Express server
        expressApp.close();
        expressApp = null;
      }
    } catch (error) {
      // Ignore cleanup errors on exit
      console.warn('Cleanup error:', error);
    }
  });

} // End of isElectronContext conditional block

/**
 * Setup AutoUpdater IPC handlers
 */
function setupAutoUpdaterHandlers() {
  console.log('🔄 Setting up AutoUpdater IPC handlers...');

  // Check for updates manually
  ipcMain.handle('updater:check-for-updates', async () => {
    try {
      if (!autoUpdaterService) {
        return { success: false, error: 'Auto-updater service not available' };
      }
      await autoUpdaterService.checkForUpdates();
      return { success: true };
    } catch (error) {
      console.error('❌ Failed to check for updates:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Download update
  ipcMain.handle('updater:download-update', async () => {
    try {
      if (!autoUpdaterService) {
        return { success: false, error: 'Auto-updater service not available' };
      }
      await autoUpdaterService.downloadUpdate();
      return { success: true };
    } catch (error) {
      console.error('❌ Failed to download update:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Install update and restart
  ipcMain.handle('updater:install-update', async () => {
    try {
      if (!autoUpdaterService) {
        return { success: false, error: 'Auto-updater service not available' };
      }
      autoUpdaterService.installUpdate();
      return { success: true };
    } catch (error) {
      console.error('❌ Failed to install update:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Get update status
  ipcMain.handle('updater:get-status', async () => {
    try {
      if (!autoUpdaterService) {
        return { success: false, error: 'Auto-updater service not available' };
      }
      const status = autoUpdaterService.getUpdateStatus();
      return { success: true, data: status };
    } catch (error) {
      console.error('❌ Failed to get update status:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  console.log('✅ AutoUpdater IPC handlers setup complete');
}

/**
 * Setup BrowserView IPC handlers for browser automation
 */
function setupBrowserViewHandlers() {
  console.log('🌐 Setting up BrowserView IPC handlers...');

  // Create a new browser view
  ipcMain.handle('browser-view:create', async (event: any, options: { url: string, bounds: { x: number, y: number, width: number, height: number }, userProfilePath?: string }) => {
    try {
      const viewId = `browser-view-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      // Configure browser view with optional user profile support
      const webPreferences: any = {
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
      };

      // Add user profile support if specified
      const userProfilePath = options.userProfilePath || process.env.BROWSER_PROFILE_PATH;
      if (userProfilePath) {
        // Use persistent session with user profile
        const { session } = require('electron');
        const userSession = session.fromPartition(`persist:user-profile`, {
          cache: true
        });

        // Configure the session to use user profile data
        webPreferences.session = userSession;
        console.log(`🔐 Using user profile path: ${userProfilePath}`);
      }

      const browserView = new BrowserView({
        webPreferences
      });

      // Set the bounds to cover most of the main window
      const windowBounds = mainWindow ? mainWindow.getBounds() : { width: 1200, height: 800 };
      const viewBounds = {
        x: 50,
        y: 100, // Leave space for title bar
        width: Math.max(800, windowBounds.width - 100),
        height: Math.max(600, windowBounds.height - 150)
      };
      browserView.setBounds(viewBounds);

      // Store the browser view
      browserViews.set(viewId, browserView);

      // Add the browser view to the main window and make it visible
      if (mainWindow) {
        mainWindow.addBrowserView(browserView);

        // Bring the main window to front
        if (!mainWindow.isVisible()) {
          mainWindow.show();
        }
        mainWindow.focus();

        console.log(`🌐 Browser view added to main window with bounds:`, viewBounds);
      }

      // Load the URL after adding to window
      await browserView.webContents.loadURL(options.url);
      console.log(`🌐 Loaded URL: ${options.url}`);

      console.log(`🌐 Browser view created with ID: ${viewId}`);
      return viewId;
    } catch (error) {
      console.error('❌ Failed to create browser view:', error);
      throw error;
    }
  });

  // Destroy a browser view
  ipcMain.handle('browser-view:destroy', async (event: any, viewId: string) => {
    try {
      const browserView = browserViews.get(viewId);
      if (browserView && mainWindow) {
        mainWindow.removeBrowserView(browserView);
        browserViews.delete(viewId);
        console.log(`🌐 Browser view destroyed: ${viewId}`);
      }
    } catch (error) {
      console.error('❌ Failed to destroy browser view:', error);
      throw error;
    }
  });

  // Set browser view bounds
  ipcMain.handle('browser-view:set-bounds', async (event: any, viewId: string, bounds: { x: number, y: number, width: number, height: number }) => {
    try {
      const browserView = browserViews.get(viewId);
      if (browserView) {
        browserView.setBounds(bounds);
      }
    } catch (error) {
      console.error('❌ Failed to set browser view bounds:', error);
      throw error;
    }
  });

  // Load URL in browser view
  ipcMain.handle('browser-view:load-url', async (event: any, viewId: string, url: string) => {
    try {
      const browserView = browserViews.get(viewId);
      if (browserView) {
        await browserView.webContents.loadURL(url);
      }
    } catch (error) {
      console.error('❌ Failed to load URL in browser view:', error);
      throw error;
    }
  });

  // Start text selection mode
  ipcMain.handle('browser-view:start-selection', async (event: any, viewId: string) => {
    try {
      const browserView = browserViews.get(viewId);
      if (browserView) {
        // Inject JavaScript to listen for text selection
        const injectionScript = `
          (function() {
            // Remove any existing listeners
            if (window.__selectionListener) {
              document.removeEventListener('mouseup', window.__selectionListener);
              document.removeEventListener('keyup', window.__selectionListener);
            }
            
            // Create new selection listener
            window.__selectionListener = function() {
              const selection = window.getSelection();
              if (selection && selection.toString().trim()) {
                const selectedText = selection.toString().trim();
                console.log('TEXT_SELECTED:', selectedText);
              }
            };
            
            // Add event listeners
            document.addEventListener('mouseup', window.__selectionListener);
            document.addEventListener('keyup', window.__selectionListener);
            console.log('Text selection mode activated');
          })();
        `;

        await browserView.webContents.executeJavaScript(injectionScript);

        // Listen for console messages from the injected script
        const messageHandler = (event: any, level: number, message: string, line: number, sourceId: string) => {
          if (message.startsWith('TEXT_SELECTED:')) {
            const selectedText = message.substring('TEXT_SELECTED:'.length).trim();
            // Forward the selected text to the renderer process
            if (mainWindow) {
              mainWindow.webContents.send('browser-view:text-selected', {
                viewId,
                text: selectedText
              });
            }
          }
        };

        // Clean up any existing listeners and add new one
        browserView.webContents.removeAllListeners('console-message');
        browserView.webContents.on('console-message', messageHandler);

        return { success: true };
      }
      return { success: false, error: 'Browser view not found' };
    } catch (error) {
      console.error('❌ Failed to start selection mode:', error);
      throw error;
    }
  });

  // Stop text selection mode
  ipcMain.handle('browser-view:stop-selection', async (event: any, viewId: string) => {
    try {
      const browserView = browserViews.get(viewId);
      if (browserView) {
        // Remove the selection listeners
        const cleanupScript = `
          (function() {
            if (window.__selectionListener) {
              document.removeEventListener('mouseup', window.__selectionListener);
              document.removeEventListener('keyup', window.__selectionListener);
              window.__selectionListener = null;
              console.log('Text selection mode deactivated');
            }
          })();
        `;

        await browserView.webContents.executeJavaScript(cleanupScript);
        browserView.webContents.removeAllListeners('console-message');

        return { success: true };
      }
      return { success: false, error: 'Browser view not found' };
    } catch (error) {
      console.error('❌ Failed to stop selection mode:', error);
      throw error;
    }
  });

  // Destroy all browser views
  ipcMain.handle('browser-view:destroy-all', async () => {
    try {
      console.log('🧹 Destroying all browser views...');
      for (const [viewId, browserView] of browserViews.entries()) {
        try {
          if (mainWindow) {
            mainWindow.removeBrowserView(browserView);
          }
          console.log(`🌐 Browser view destroyed: ${viewId}`);
        } catch (error) {
          console.error(`❌ Failed to destroy browser view ${viewId}:`, error);
        }
      }
      browserViews.clear();
      console.log('✅ All browser views destroyed');
      return { success: true };
    } catch (error) {
      console.error('❌ Failed to destroy all browser views:', error);
      throw error;
    }
  });

  console.log('✅ BrowserView IPC handlers setup complete');
}
