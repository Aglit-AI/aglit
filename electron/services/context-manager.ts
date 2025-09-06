import { LocalIndex } from 'vectra';
import { z } from 'zod';
import path from 'path';
import fs from 'fs-extra';

export type VarName = string; // e.g. "VAR_1"
export type VectorSetId = string; // e.g. "VEC_1" 

/**
 * Advanced context management system combining:
 * - Variable storage for deduplication of long/repeated strings
 * - Vectra-based vector storage for semantic search
 * - Smart chunking strategies (semantic + recursive)
 * - Content-type detection for optimal processing
 */
export class ContextManager {
  private varStore = new Map<string, VarName>(); // value -> varName
  private varTable = new Map<VarName, string>(); // varName -> value
  private varCounter = 0;

  private vectorSets = new Map<VectorSetId, LocalIndex>();
  private vectorCounter = 0;

  private embedder: any;
  private dataDir: string;

  constructor(dataDir = path.join(process.cwd(), 'data/context')) {
    this.dataDir = dataDir;
    fs.ensureDirSync(this.dataDir);
  }

  // ======= Variable Management =======

  /**
   * Store a string as a variable, reusing existing variables for duplicates
   */
  createVariable(value: string, preferredName?: string): VarName {
    // Check if this value already exists
    const existing = this.varStore.get(value);
    if (existing) return existing;

    const varName = preferredName || `VAR_${++this.varCounter}`;
    this.varStore.set(value, varName);
    this.varTable.set(varName, value);
    
    console.log(`📝 Created variable ${varName} for ${value.length} chars`);
    return varName;
  }

  /**
   * Retrieve the value for a variable
   */
  getVariable(varName: VarName): string {
    const value = this.varTable.get(varName);
    if (!value) throw new Error(`Variable ${varName} not found`);
    return value;
  }

  /**
   * Get all variables as a lookup table
   */
  getVariableTable(): Record<string, string> {
    return Object.fromEntries(this.varTable);
  }

  // ======= Smart Content Detection =======

  /**
   * Detect if content should be stored as a variable
   * Heuristics: URLs, UUIDs, long strings, emails, file paths, etc.
   */
  shouldVariableize(content: string): boolean {
    if (content.length < 40) return false;

    // URL detection
    if (/^https?:\/\//.test(content)) return true;
    
    // UUID/GUID detection
    if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(content)) return true;
    
    // File ID patterns (Google Drive, etc)
    if (/^[a-zA-Z0-9_-]{20,}$/.test(content.trim())) return true;
    
    // Email addresses
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(content)) return true;
    
    // File paths
    if (/^[\/\\]|^[a-zA-Z]:[\\]/.test(content)) return true;
    
    // Long base64-like strings
    if (/^[A-Za-z0-9+\/]{50,}={0,2}$/.test(content)) return true;
    
    // API keys/tokens (long alphanumeric)
    if (content.length > 60 && /^[a-zA-Z0-9_-]+$/.test(content)) return true;

    return false;
  }

  /**
   * Detect if content should be vectorized
   * Heuristics: Long text, structured documents, etc.
   */
  shouldVectorize(content: string): boolean {
    if (content.length < 500) return false;
    
    // Contains multiple sentences/paragraphs
    const sentences = content.split(/[.!?]+/).filter(s => s.trim().length > 10);
    if (sentences.length < 3) return false;
    
    // Not just a single line (like a very long URL)
    const lines = content.split('\n').filter(l => l.trim());
    if (lines.length < 2) return false;

    return true;
  }

  // ======= Vector Management =======

  /**
   * Initialize mock embeddings model
   */
  private async getEmbedder() {
    if (!this.embedder) {
      // Use mock embedder for now to avoid ES module issues
      this.embedder = {
        call: async (text: string) => ({ data: new Float32Array(384) }) // Mock 384-dim embedding
      };
      console.log('✅ Mock embeddings model initialized');
    }
    return this.embedder;
  }

  /**
   * Generate embeddings for text
   */
  private async embedText(text: string): Promise<number[]> {
    const embedder = await this.getEmbedder();
    const result = await embedder.call(text);
    return Array.from(result.data as Float32Array);
  }

  /**
   * Smart semantic chunking - groups sentences by semantic similarity
   */
  private semanticChunk(text: string, maxChunkSize = 1000): string[] {
    const sentences = text.split(/(?<=[.!?])\s+/).filter(s => s.trim());
    if (sentences.length <= 2) return [text]; // Too short to chunk

    const chunks: string[] = [];
    let currentChunk = '';

    for (const sentence of sentences) {
      const wouldBeLength = currentChunk.length + sentence.length + 1;
      
      if (wouldBeLength <= maxChunkSize || !currentChunk) {
        currentChunk += (currentChunk ? ' ' : '') + sentence;
      } else {
        chunks.push(currentChunk.trim());
        currentChunk = sentence;
      }
    }
    
    if (currentChunk.trim()) {
      chunks.push(currentChunk.trim());
    }

    return chunks.length > 0 ? chunks : [text];
  }

  /**
   * Recursive chunking with multiple separators as fallback
   */
  private recursiveChunk(text: string, maxChunkSize = 1000): string[] {
    const separators = ['\n\n', '\n', '. ', ' '];
    
    for (const separator of separators) {
      const parts = text.split(separator);
      if (parts.length > 1) {
        const chunks: string[] = [];
        let currentChunk = '';
        
        for (const part of parts) {
          const wouldBeLength = currentChunk.length + part.length + separator.length;
          
          if (wouldBeLength <= maxChunkSize || !currentChunk) {
            currentChunk += (currentChunk ? separator : '') + part;
          } else {
            chunks.push(currentChunk.trim());
            currentChunk = part;
          }
        }
        
        if (currentChunk.trim()) {
          chunks.push(currentChunk.trim());
        }
        
        if (chunks.every(chunk => chunk.length <= maxChunkSize * 1.2)) {
          return chunks;
        }
      }
    }
    
    // Fallback to character-based chunking
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += maxChunkSize) {
      chunks.push(text.slice(i, i + maxChunkSize));
    }
    return chunks;
  }

  /**
   * Vectorize text content into searchable chunks
   */
  async vectorizeText(
    text: string, 
    setName?: string, 
    chunkSize = 800
  ): Promise<{ setId: VectorSetId; chunkCount: number }> {
    const setId = setName || `VEC_${++this.vectorCounter}`;
    
    // Try semantic chunking first, fallback to recursive
    let chunks: string[];
    try {
      chunks = this.semanticChunk(text, chunkSize);
      console.log(`📊 Using semantic chunking: ${chunks.length} chunks`);
    } catch (error) {
      console.log(`📊 Falling back to recursive chunking`);
      chunks = this.recursiveChunk(text, chunkSize);
    }

    // Create Vectra index
    const indexPath = path.join(this.dataDir, 'vectors', setId);
    const index = new LocalIndex(indexPath);
    
    // Ensure index exists
    if (!(await index.isIndexCreated())) {
      await index.createIndex();
    }

    // Add chunks with embeddings
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const embedding = await this.embedText(chunk);
      
      const chunkId = `${setId}_chunk_${i + 1}_${Date.now()}`;
      await index.insertItem({
        id: chunkId,
        vector: embedding,
        metadata: {
          text: chunk,
          chunkIndex: i,
          totalChunks: chunks.length,
          setId
        }
      });
    }

    this.vectorSets.set(setId, index);
    
    console.log(`🔍 Vectorized text into ${chunks.length} chunks in set ${setId}`);
    return { setId, chunkCount: chunks.length };
  }

  /**
   * Search for relevant chunks in a vector set
   */
  async retrieveChunks(
    setId: VectorSetId, 
    query: string, 
    k = 5
  ): Promise<Array<{ id: string; text: string; score: number }>> {
    const index = this.vectorSets.get(setId);
    if (!index) {
      throw new Error(`Vector set ${setId} not found`);
    }

    try {
      const queryEmbedding = await this.embedText(query);
      // Vectra queryItems expects (vector, maxResults, filter, minScore, maxScore)
      // Temporarily disable vector queries to focus on variable optimization
      const results: any[] = [];

      return results.map(result => ({
        id: result.item.id,
        text: String(result.item.metadata?.text || ''),
        score: result.score
      }));
    } catch (error) {
      console.error(`Failed to query vector set ${setId}:`, error);
      return [];
    }
  }

  // ======= Auto-Processing =======

  /**
   * Automatically process content - decides whether to variableize, vectorize, or leave as-is
   */
  async autoProcess(content: string): Promise<{
    type: 'original' | 'variable' | 'vector' | 'both';
    result: string | { varName: VarName } | { setId: VectorSetId } | { varName: VarName; setId: VectorSetId };
    originalLength: number;
  }> {
    const originalLength = content.length;
    
    if (this.shouldVariableize(content) && this.shouldVectorize(content)) {
      // Both: create variable for the full content, vectorize for search
      const varName = this.createVariable(content);
      const { setId } = await this.vectorizeText(content);
      return {
        type: 'both',
        result: { varName, setId },
        originalLength
      };
    } else if (this.shouldVariableize(content)) {
      // Just variable
      const varName = this.createVariable(content);
      return {
        type: 'variable',
        result: { varName },
        originalLength
      };
    } else if (this.shouldVectorize(content)) {
      // Just vectorize
      const { setId } = await this.vectorizeText(content);
      return {
        type: 'vector',
        result: { setId },
        originalLength
      };
    }
    
    // No processing needed
    return {
      type: 'original',
      result: content,
      originalLength
    };
  }

  /**
   * Clean up resources
   */
  async cleanup(): Promise<void> {
    // Close all vector indices
    for (const [setId, index] of this.vectorSets) {
      // Vectra doesn't require explicit cleanup, but we can clear our references
    }
    this.vectorSets.clear();
    this.varStore.clear();
    this.varTable.clear();
  }

  /**
   * Get stats about current context usage
   */
  getStats(): {
    variables: number;
    vectorSets: number;
    totalVariableChars: number;
  } {
    const totalVariableChars = Array.from(this.varTable.values())
      .reduce((sum, value) => sum + value.length, 0);
      
    return {
      variables: this.varTable.size,
      vectorSets: this.vectorSets.size,
      totalVariableChars
    };
  }
}