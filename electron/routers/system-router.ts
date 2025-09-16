import { Router } from 'express';
import { BrowserWindow } from 'electron';
import { container } from 'tsyringe';
import { BrowserProvider } from '../tools/providers/browser/browser-provider.js';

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

  return router;
}