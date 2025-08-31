import { Router, Request, Response } from 'express';
import { BrowserWindow, BrowserView } from 'electron';

export interface IPCRouterDependencies {
  mainWindow: BrowserWindow;
  ollamaInstaller: any;
}

export function createIPCRouter(deps: IPCRouterDependencies) {
  const router = Router();
  const browserViews = new Map<string, BrowserView>();

  // Browser View handlers
  router.post('/browser/create', async (req: Request, res: Response) => {
    try {
      const { url, title } = req.body;
      
      if (!url) {
        res.status(400).json({ error: 'URL is required' });
        return;
      }

      const viewId = `browser-${Date.now()}`;
      const view = new BrowserView({
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          webSecurity: true,
          allowRunningInsecureContent: false,
          plugins: true,
          experimentalFeatures: false,
          webviewTag: true
        }
      });

      browserViews.set(viewId, view);
      await view.webContents.loadURL(url);
      
      res.json({ success: true, data: { viewId, title } });
    } catch (error) {
      console.error('Create browser view error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  router.delete('/browser/:viewId', async (req: Request, res: Response) => {
    try {
      const { viewId } = req.params;
      const view = browserViews.get(viewId);
      
      if (view) {
        deps.mainWindow.removeBrowserView(view);
        browserViews.delete(viewId);
        res.json({ success: true });
      } else {
        res.status(404).json({ success: false, error: 'View not found' });
      }
    } catch (error) {
      console.error('Destroy browser view error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  router.post('/browser/:viewId/show', async (req: Request, res: Response) => {
    try {
      const { viewId } = req.params;
      const view = browserViews.get(viewId);
      
      if (view) {
        deps.mainWindow.addBrowserView(view);
        view.setBounds({ x: 0, y: 0, width: 800, height: 600 });
        view.setAutoResize({ width: true, height: true });
        res.json({ success: true });
      } else {
        res.status(404).json({ success: false, error: 'View not found' });
      }
    } catch (error) {
      console.error('Show browser view error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  router.post('/browser/:viewId/hide', async (req: Request, res: Response) => {
    try {
      const { viewId } = req.params;
      const view = browserViews.get(viewId);
      
      if (view) {
        deps.mainWindow.removeBrowserView(view);
        res.json({ success: true });
      } else {
        res.status(404).json({ success: false, error: 'View not found' });
      }
    } catch (error) {
      console.error('Hide browser view error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  // Ollama Installer handlers
  router.post('/ollama/install', async (req: Request, res: Response) => {
    try {
      await deps.ollamaInstaller.install();
      res.json({ success: true });
    } catch (error) {
      console.error('Ollama install error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  router.get('/ollama/status', async (req: Request, res: Response) => {
    try {
      const status = await deps.ollamaInstaller.getStatus();
      res.json({ success: true, data: status });
    } catch (error) {
      console.error('Ollama status error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  // Cleanup method for when the app is closing
  router.post('/cleanup', async (req: Request, res: Response) => {
    try {
      // Clean up browser views
      for (const [viewId, view] of browserViews) {
        try {
          deps.mainWindow.removeBrowserView(view);
        } catch (error) {
          console.error(`Error cleaning up browser view ${viewId}:`, error);
        }
      }
      browserViews.clear();
      
      res.json({ success: true, message: 'Cleanup completed' });
    } catch (error) {
      console.error('Cleanup error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  return router;
}
