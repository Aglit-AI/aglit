import { singleton } from 'tsyringe';
import path from 'path';
import os from 'os';
import { PathManager } from '../../utils/path-manager';
import { perfLog } from '../../utils/perf-log';

// Type definitions for the pipeline
type FeatureExtractionPipeline = (
  text: string | string[],
  options?: { pooling?: 'none' | 'mean' | 'cls'; normalize?: boolean }
) => Promise<{ data: Float32Array }>;

// Using 'any' for the module type to avoid conflicts with the actual @xenova/transformers types
type TransformersModule = any;

@singleton()
export class SemanticMatchingService {
  private pipeline: FeatureExtractionPipeline | null = null;
  private embeddingCache = new Map<string, Float32Array>();
  private initializationPromise: Promise<void> | null = null;
  private transformersModule: TransformersModule | null = null;

  // Configuration
  private readonly MODEL_NAME = 'Xenova/all-MiniLM-L6-v2';
  private readonly SIMILARITY_THRESHOLD = 0.5; // Lower threshold for semantic matches

  constructor() {}

  async initialize(): Promise<void> {
    if (this.pipeline) return;
    if (this.initializationPromise) return this.initializationPromise;

    this.initializationPromise = (async () => {
      const initStart = performance.now();
      perfLog('[PERF] SemanticMatchingService.initialize() STARTING...');
      try {
        // Dynamic import to avoid startup penalty
        // @ts-ignore - Dynamic import of ESM module
        const importStart = performance.now();
        this.transformersModule = await import('@xenova/transformers');
        perfLog(
          `[PERF] SemanticMatchingService import @xenova/transformers: ${(performance.now() - importStart).toFixed(1)}ms`
        );

        if (this.transformersModule) {
          // Configure cache directory to be in user home to avoid permission issues
          // especially in packaged applications
          this.transformersModule.env.cacheDir = path.join(
            PathManager.getUserDataPath(),
            'cache',
            'transformers'
          );
          this.transformersModule.env.allowLocalModels = false; // Force download/cache

          const pipelineStart = performance.now();
          this.pipeline = await this.transformersModule.pipeline(
            'feature-extraction',
            this.MODEL_NAME,
            { quantized: true }
          );
          perfLog(
            `[PERF] SemanticMatchingService pipeline load: ${(performance.now() - pipelineStart).toFixed(1)}ms`
          );

          perfLog(
            `[PERF] SemanticMatchingService.initialize() COMPLETED: ${(performance.now() - initStart).toFixed(1)}ms total`
          );
          console.log('[SemanticMatchingService] Model initialized:', this.MODEL_NAME);
        }
      } catch (error) {
        perfLog(
          `[PERF] SemanticMatchingService.initialize() FAILED: ${(performance.now() - initStart).toFixed(1)}ms`
        );
        console.error('[SemanticMatchingService] Failed to initialize transformers:', error);
        // Fallback or just stay uninitialized (service will degrade gracefully)
      }
    })();

    return this.initializationPromise;
  }

  async getEmbedding(text: string): Promise<Float32Array | null> {
    if (!text) return null;

    // Check cache first
    const cached = this.embeddingCache.get(text);
    if (cached) return cached;

    // Ensure initialized
    if (!this.pipeline) {
      await this.initialize();
    }

    if (!this.pipeline) return null;

    try {
      // Generate embedding
      // mean_pooling=true, normalize=true for cosine similarity
      const output = await this.pipeline(text, { pooling: 'mean', normalize: true });
      const embedding = output.data;

      // Cache it
      this.embeddingCache.set(text, embedding);

      // Basic LRU-ish cleanup if cache gets too big (simple approach)
      if (this.embeddingCache.size > 1000) {
        const firstKey = this.embeddingCache.keys().next().value;
        if (firstKey) this.embeddingCache.delete(firstKey);
      }

      return embedding;
    } catch (error) {
      console.warn(`[SemanticMatchingService] Failed to embed text "${text}":`, error);
      return null;
    }
  }

  /**
   * Calculate cosine similarity between two embeddings.
   * Embeddings are assumed to be normalized, so dot product is sufficient.
   */
  cosineSimilarity(vecA: Float32Array, vecB: Float32Array): number {
    if (vecA.length !== vecB.length) return 0;

    // Since we used { normalize: true }, dot product == cosine similarity
    let dot = 0;
    for (let i = 0; i < vecA.length; i++) {
      dot += vecA[i] * vecB[i];
    }
    return dot;
  }

  async scoreSemanticSimilarity(textA: string, textB: string): Promise<number> {
    const vecA = await this.getEmbedding(textA);
    const vecB = await this.getEmbedding(textB);

    if (!vecA || !vecB) return 0;

    return this.cosineSimilarity(vecA, vecB);
  }

  /**
   * Batch process sample utterances to warm up the cache.
   * Useful to call when tools are loaded.
   */
  async cacheEmbeddings(texts: string[]): Promise<void> {
    if (!this.pipeline && !this.initializationPromise) {
      return;
    }

    if (!this.pipeline) {
      await this.initialize();
    }

    if (!this.pipeline) {
      return;
    }

    // Process in chunks to avoid blocking too long
    const CHUNK_SIZE = 10;
    for (let i = 0; i < texts.length; i += CHUNK_SIZE) {
      const chunk = texts.slice(i, i + CHUNK_SIZE);
      await Promise.all(chunk.map(text => this.getEmbedding(text)));
      // Small yield
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
}
