/**
 * Embedding Generation SPI types
 */

import type { ImageInput, EmbeddingInputType } from './types';

// =============================================================================
// Embedding Request/Response Types
// =============================================================================

/**
 * Embedding generation request (POST /v1/embedding/generate)
 */
export interface EmbeddingRequest {
  /** Input items to embed */
  input: string[] | ImageInput[];
  /** Embedding model to use */
  modelId?: string;
  /** Input type */
  inputType?: EmbeddingInputType;
  /** Normalize vectors to unit length */
  normalize?: boolean;
  /** Target dimensions (if model supports truncation) */
  dimensions?: number;
}

/**
 * Embedding generation response
 */
export interface EmbeddingResponse {
  /** Generated embeddings */
  embeddings: EmbeddingVector[];
  /** Model used */
  model?: string;
  /** Total tokens processed */
  totalTokens?: number;
}

/**
 * Individual embedding vector
 */
export interface EmbeddingVector {
  /** Index of input item */
  index: number;
  /** Embedding vector */
  embedding: number[];
}

// =============================================================================
// Embedding Provider Interface
// =============================================================================

/**
 * Interface that Embedding providers must implement
 */
export interface EmbeddingProvider {
  /**
   * Generate embeddings for inputs
   * @param request - Embedding request
   * @returns Embedding vectors
   */
  embed(request: EmbeddingRequest): Promise<EmbeddingResponse>;

  /**
   * Generate embedding for a single text
   * @param text - Text to embed
   * @param options - Embedding options
   * @returns Embedding vector
   */
  embedText(text: string, options?: Partial<EmbeddingRequest>): Promise<number[]>;

  /**
   * Generate embeddings for multiple texts
   * @param texts - Texts to embed
   * @param options - Embedding options
   * @returns Embedding vectors
   */
  embedTexts(texts: string[], options?: Partial<EmbeddingRequest>): Promise<number[][]>;

  /**
   * Generate embedding for an image
   * @param image - Image input
   * @param options - Embedding options
   * @returns Embedding vector
   */
  embedImage?(image: ImageInput, options?: Partial<EmbeddingRequest>): Promise<number[]>;

  /**
   * Calculate similarity between two embeddings
   * @param a - First embedding vector
   * @param b - Second embedding vector
   * @returns Cosine similarity (-1 to 1)
   */
  similarity(a: number[], b: number[]): number;
}

// =============================================================================
// Embedding Utility Functions
// =============================================================================

/**
 * Calculate cosine similarity between two vectors
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error('Vectors must have the same length');
  }

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  const magnitude = Math.sqrt(normA) * Math.sqrt(normB);
  if (magnitude === 0) return 0;

  return dotProduct / magnitude;
}

/**
 * Calculate Euclidean distance between two vectors
 */
export function euclideanDistance(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error('Vectors must have the same length');
  }

  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }

  return Math.sqrt(sum);
}

/**
 * Normalize a vector to unit length
 */
export function normalizeVector(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((sum, val) => sum + val * val, 0));
  if (norm === 0) return v;
  return v.map(val => val / norm);
}

/**
 * Find top-k most similar items from a list of embeddings
 */
export function findTopK(
  query: number[],
  embeddings: number[][],
  k: number
): { index: number; score: number }[] {
  const scores = embeddings.map((emb, index) => ({
    index,
    score: cosineSimilarity(query, emb),
  }));

  scores.sort((a, b) => b.score - a.score);
  return scores.slice(0, k);
}

/**
 * Default embedding configuration
 */
export const DEFAULT_EMBEDDING_CONFIG = {
  inputType: 'text' as EmbeddingInputType,
  normalize: true,
};

/**
 * Common embedding dimensions
 */
export const COMMON_DIMENSIONS = {
  SMALL: 384,
  MEDIUM: 768,
  LARGE: 1024,
  XLARGE: 1536,
  OPENAI_ADA: 1536,
  OPENAI_3_SMALL: 1536,
  OPENAI_3_LARGE: 3072,
  COHERE_EMBED_V3: 1024,
  VOYAGE_2: 1024,
} as const;
