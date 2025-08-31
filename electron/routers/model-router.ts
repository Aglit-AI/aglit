import { Router, Request, Response } from 'express';

export interface ModelRouterDependencies {
  ollamaInstaller: any;
}

export function createModelRouter(deps: ModelRouterDependencies) {
  const router = Router();

  // Ollama installation and management
  router.post('/ollama/install', async (req: Request, res: Response) => {
    try {
      console.log('🚀 Starting Ollama installation...');
      
      // This would call the ollamaInstaller.install() method
      // For now, we'll simulate the installation
      const result = await deps.ollamaInstaller.install();
      
      res.json({ 
        success: true, 
        message: 'Ollama installation completed',
        data: result 
      });
    } catch (error) {
      console.error('Ollama installation error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  router.get('/ollama/status', async (req: Request, res: Response) => {
    try {
      // This would check if Ollama is installed and running
      const status = await deps.ollamaInstaller.getStatus();
      
      res.json({ 
        success: true, 
        data: status 
      });
    } catch (error) {
      console.error('Get Ollama status error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  router.post('/ollama/start', async (req: Request, res: Response) => {
    try {
      console.log('🚀 Starting Ollama service...');
      
      // This would start the Ollama service
      const result = await deps.ollamaInstaller.start();
      
      res.json({ 
        success: true, 
        message: 'Ollama service started',
        data: result 
      });
    } catch (error) {
      console.error('Start Ollama service error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  router.post('/ollama/stop', async (req: Request, res: Response) => {
    try {
      console.log('🛑 Stopping Ollama service...');
      
      // This would stop the Ollama service
      const result = await deps.ollamaInstaller.stop();
      
      res.json({ 
        success: true, 
        message: 'Ollama service stopped',
        data: result 
      });
    } catch (error) {
      console.error('Stop Ollama service error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  // Model management
  router.get('/models', async (req: Request, res: Response) => {
    try {
      // This would list available models
      const models = await deps.ollamaInstaller.listModels();
      
      res.json({ 
        success: true, 
        data: { models } 
      });
    } catch (error) {
      console.error('List models error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  router.post('/models/pull', async (req: Request, res: Response) => {
    try {
      const { modelName } = req.body;
      
      if (!modelName) {
        res.status(400).json({ error: 'modelName is required' });
        return;
      }

      console.log(`📥 Pulling model: ${modelName}`);
      
      // This would pull a specific model
      const result = await deps.ollamaInstaller.pullModel(modelName);
      
      res.json({ 
        success: true, 
        message: `Model ${modelName} pulled successfully`,
        data: result 
      });
    } catch (error) {
      console.error('Pull model error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  router.delete('/models/:modelName', async (req: Request, res: Response) => {
    try {
      const { modelName } = req.params;
      
      console.log(`🗑️ Removing model: ${modelName}`);
      
      // This would remove a specific model
      const result = await deps.ollamaInstaller.removeModel(modelName);
      
      res.json({ 
        success: true, 
        message: `Model ${modelName} removed successfully`,
        data: result 
      });
    } catch (error) {
      console.error('Remove model error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  // Health check
  router.get('/health', async (req: Request, res: Response) => {
    try {
      const status = await deps.ollamaInstaller.getStatus();
      
      res.json({ 
        status: 'ok', 
        timestamp: new Date().toISOString(),
        ollama: status 
      });
    } catch (error) {
      console.error('Health check error:', error);
      res.status(500).json({ 
        status: 'error',
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  return router;
}
