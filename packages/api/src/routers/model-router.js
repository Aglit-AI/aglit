"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createModelRouter = createModelRouter;
const express_1 = require("express");
function createModelRouter(deps) {
    const router = (0, express_1.Router)();
    // Ollama installation and management
    router.post('/ollama/install', async (req, res) => {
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
        }
        catch (error) {
            console.error('Ollama installation error:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error'
            });
        }
    });
    router.get('/ollama/status', async (req, res) => {
        try {
            // This would check if Ollama is installed and running
            const status = await deps.ollamaInstaller.getStatus();
            res.json({
                success: true,
                data: status
            });
        }
        catch (error) {
            console.error('Get Ollama status error:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error'
            });
        }
    });
    router.post('/ollama/start', async (req, res) => {
        try {
            console.log('🚀 Starting Ollama service...');
            // This would start the Ollama service
            const result = await deps.ollamaInstaller.start();
            res.json({
                success: true,
                message: 'Ollama service started',
                data: result
            });
        }
        catch (error) {
            console.error('Start Ollama service error:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error'
            });
        }
    });
    router.post('/ollama/stop', async (req, res) => {
        try {
            console.log('🛑 Stopping Ollama service...');
            // This would stop the Ollama service
            const result = await deps.ollamaInstaller.stop();
            res.json({
                success: true,
                message: 'Ollama service stopped',
                data: result
            });
        }
        catch (error) {
            console.error('Stop Ollama service error:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error'
            });
        }
    });
    // Model management
    router.get('/', async (req, res) => {
        try {
            // This would list available models
            const models = await deps.ollamaInstaller.listModels();
            res.json({
                success: true,
                data: { models }
            });
        }
        catch (error) {
            console.error('List models error:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error'
            });
        }
    });
    router.post('/models/pull', async (req, res) => {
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
                message: `Model ${modelName} pull initiated`,
                data: result
            });
        }
        catch (error) {
            console.error('Pull model error:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error'
            });
        }
    });
    // Progress tracking for model downloads using Server-Sent Events
    router.get('/ollama/progress/:modelName', (req, res) => {
        const { modelName } = req.params;
        console.log(`📊 Setting up progress tracking for model: ${modelName}`);
        // Set headers for Server-Sent Events
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': 'Cache-Control'
        });
        // Send initial connection message
        res.write(`data: ${JSON.stringify({
            status: 'downloading',
            progress: 0,
            message: 'Starting download...'
        })}\n\n`);
        // Simulate progress updates (in real implementation, this would come from Ollama)
        let progress = 0;
        const progressInterval = setInterval(() => {
            progress += Math.random() * 15; // Random progress increment
            if (progress >= 100) {
                progress = 100;
                clearInterval(progressInterval);
                // Send completion message
                res.write(`data: ${JSON.stringify({
                    status: 'completed',
                    progress: 100,
                    message: 'Download completed successfully'
                })}\n\n`);
                res.end();
            }
            else {
                // Send progress update
                res.write(`data: ${JSON.stringify({
                    status: 'downloading',
                    progress: Math.round(progress),
                    message: `Downloading... ${Math.round(progress)}%`
                })}\n\n`);
            }
        }, 1000);
        // Handle client disconnect
        req.on('close', () => {
            console.log(`📊 Client disconnected from progress tracking for: ${modelName}`);
            clearInterval(progressInterval);
            res.end();
        });
        // Handle errors
        req.on('error', (error) => {
            console.error(`📊 Progress tracking error for ${modelName}:`, error);
            clearInterval(progressInterval);
            res.end();
        });
    });
    router.delete('/models/:modelName', async (req, res) => {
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
        }
        catch (error) {
            console.error('Remove model error:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error'
            });
        }
    });
    // Health check
    router.get('/health', async (req, res) => {
        try {
            const status = await deps.ollamaInstaller.getStatus();
            res.json({
                status: 'ok',
                timestamp: new Date().toISOString(),
                ollama: status
            });
        }
        catch (error) {
            console.error('Health check error:', error);
            res.status(500).json({
                status: 'error',
                error: error instanceof Error ? error.message : 'Unknown error'
            });
        }
    });
    return router;
}
