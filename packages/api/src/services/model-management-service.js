"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ModelManagementService = void 0;
const DEFAULT_MODELS = [
    {
        id: 'qwen3:4b-instruct',
        name: 'Qwen 3 4B Instruct',
        endpoint: 'http://localhost:11434',
        apiType: 'ollama',
        options: {
            temperature: 0.1,
            keep_alive: '-1', // Keep model loaded indefinitely for consistent performance
            num_predict: 8192, // Large response size for complex tool outputs and descriptions
        },
    },
];
class ModelManagementService {
    getDefaultModel(modelId) {
        return DEFAULT_MODELS.find(model => model.id === modelId) || null;
    }
    async getModel(modelId) {
        const defaultModel = this.getDefaultModel(modelId);
        if (defaultModel) {
            return defaultModel;
        }
        // TODO: Add database integration for custom model lookup
        return null;
    }
    async getAllModels() {
        // For now, just return default models
        // TODO: Add database integration to include custom models
        return DEFAULT_MODELS;
    }
    getDefaultModelId() {
        return 'qwen3:4b-instruct';
    }
}
exports.ModelManagementService = ModelManagementService;
