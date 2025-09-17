import { Router } from 'express';
import { BrowserWindow } from 'electron';
import { container } from 'tsyringe';
import { BrowserProvider } from '../tools/providers/browser/browser-provider';

export interface SystemRouterDependencies {
  // Future system dependencies can be added here
}

export function createSystemRouter(deps?: SystemRouterDependencies) {
  const router = Router();

  // Handle traffic light hover for macOS window controls
  router.post('/traffic-light-hover', async (req, res) => {
    try {
      const { isHovered } = req.body;

      // Get the main window
      const mainWindow = BrowserWindow.getAllWindows().find(win => !win.isDestroyed());

      if (mainWindow) {
        // Send the hover state to the main window
        if (typeof isHovered === 'boolean') {
          // Handle traffic light visibility based on hover state
          // This matches the IPC handler functionality in main.ts
          console.log(`🎯 [System] Traffic light hover: ${isHovered}`);

          // You can add any additional window styling logic here
          // For now, we just acknowledge the request
          res.json({
            success: true,
            message: `Traffic light hover state updated: ${isHovered}`
          });
        } else {
          res.status(400).json({
            success: false,
            error: 'isHovered must be a boolean'
          });
        }
      } else {
        res.status(404).json({
          success: false,
          error: 'Main window not found'
        });
      }
    } catch (error) {
      console.error('Traffic light hover error:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to handle traffic light hover'
      });
    }
  });

  // Health check endpoint for system router
  router.get('/health', (req, res) => {
    res.json({
      success: true,
      message: 'System router is healthy',
      timestamp: new Date().toISOString()
    });
  });

  // Global cleanup endpoint for background processes and browser sessions
  router.post('/cleanup', async (req, res) => {
    try {
      console.log('🧹 [System] Performing global cleanup...');

      // Cleanup browser provider background executions
      try {
        const browserProvider = container.resolve(BrowserProvider);
        await browserProvider.cleanup();
        console.log('✅ [System] Browser provider cleanup completed');
      } catch (error) {
        console.warn('⚠️ [System] Browser provider cleanup failed:', error);
      }

      res.json({
        success: true,
        message: 'Global cleanup completed',
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      console.error('❌ [System] Cleanup failed:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to perform cleanup',
        timestamp: new Date().toISOString()
      });
    }
  });

  // Remote MCP Security Control Endpoints
  // Note: These will be connected to main process functions via callbacks
  let remoteMCPControlCallbacks: {
    enable?: () => Promise<any>;
    disable?: () => Promise<any>;
    emergency?: () => Promise<any>;
    status?: () => any;
  } = {};

  // Method to register control callbacks from main process
  (router as any).setRemoteMCPCallbacks = (callbacks: typeof remoteMCPControlCallbacks) => {
    remoteMCPControlCallbacks = callbacks;
  };

  // Enable remote MCP access (SECURITY SENSITIVE)
  router.post('/enable-remote-mcp', async (req, res) => {
    try {
      console.log('🔐 [System] Remote MCP enable requested');

      if (!remoteMCPControlCallbacks.enable) {
        return res.status(503).json({
          success: false,
          error: 'Remote MCP control not available',
          timestamp: new Date().toISOString()
        });
      }

      const result = await remoteMCPControlCallbacks.enable();

      console.log('🔐 [System] Remote MCP enable result:', result.success ? 'SUCCESS' : 'FAILED');

      res.json({
        ...result,
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      console.error('❌ [System] Remote MCP enable failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to enable remote MCP',
        timestamp: new Date().toISOString()
      });
    }
  });

  // Disable remote MCP access (SECURITY CRITICAL)
  router.post('/disable-remote-mcp', async (req, res) => {
    try {
      console.log('🛑 [System] Remote MCP disable requested');

      if (!remoteMCPControlCallbacks.disable) {
        return res.status(503).json({
          success: false,
          error: 'Remote MCP control not available',
          timestamp: new Date().toISOString()
        });
      }

      const result = await remoteMCPControlCallbacks.disable();

      console.log('🛑 [System] Remote MCP disable result:', result.success ? 'SUCCESS' : 'FAILED');

      res.json({
        ...result,
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      console.error('❌ [System] Remote MCP disable failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to disable remote MCP',
        timestamp: new Date().toISOString()
      });
    }
  });

  // Emergency kill remote MCP (NUCLEAR OPTION)
  router.post('/emergency-kill-remote-mcp', async (req, res) => {
    try {
      console.log('🚨 [System] EMERGENCY: Remote MCP kill requested');

      if (!remoteMCPControlCallbacks.emergency) {
        return res.status(503).json({
          success: false,
          error: 'Remote MCP emergency control not available',
          timestamp: new Date().toISOString()
        });
      }

      const result = await remoteMCPControlCallbacks.emergency();

      console.log('🚨 [System] EMERGENCY: Remote MCP kill result:', result.success ? 'SUCCESS' : 'FAILED');

      res.json({
        ...result,
        emergency: true,
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      console.error('❌ [System] Emergency remote MCP kill failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Emergency kill failed',
        emergency: true,
        timestamp: new Date().toISOString()
      });
    }
  });

  // Get remote MCP status
  router.get('/remote-mcp-status', (req, res) => {
    try {
      const status = remoteMCPControlCallbacks.status ? remoteMCPControlCallbacks.status() : {
        enabled: false,
        available: false
      };

      res.json({
        ...status,
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      console.error('❌ [System] Remote MCP status check failed:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to get remote MCP status',
        timestamp: new Date().toISOString()
      });
    }
  });

  return router;
}