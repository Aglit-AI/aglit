/**
 * Entity Memory Types
 *
 * Types for app-specific and website-specific memories that help agents
 * learn from interactions and become faster over time.
 *
 * Note: EntityMemory is generated from YAML schema and exported from
 * generated/tool-schemas.ts. Import it from @aglit-ai/types directly.
 */

/**
 * App-specific memory update for respond_to_user tool.
 * Used to create, update, or delete memories for a specific app.
 */
export interface AppMemoryUpdate {
  /** Bundle ID of the application (e.g., "com.apple.reminders") */
  appId: string;
  /** Array of memory operations to apply */
  memories: Array<{
    /** Memory ID - include to update existing, omit to create new */
    id?: string;
    /** Memory content */
    content: string;
    /** Set to true to delete this memory by ID */
    delete?: boolean;
  }>;
}

/**
 * Website-specific memory update for respond_to_user tool.
 * Used to create, update, or delete memories for a specific URL path.
 */
export interface WebsiteMemoryUpdate {
  /** URL key: domain + path (e.g., "github.com/user/repo" or just "github.com") */
  urlKey: string;
  /** Array of memory operations to apply */
  memories: Array<{
    /** Memory ID - include to update existing, omit to create new */
    id?: string;
    /** Memory content */
    content: string;
    /** Set to true to delete this memory by ID */
    delete?: boolean;
  }>;
}

/**
 * Global cross-session memory operation for respond_to_user tool.
 * Used to create, update, or delete global memories by ID.
 */
export interface GlobalMemoryOperation {
  /** Memory ID - include to update existing, omit to create new */
  id?: string;
  /** Memory content */
  content: string;
  /** Set to true to delete this memory by ID */
  delete?: boolean;
}

/**
 * Stored global memory record.
 */
export interface GlobalMemoryRecord {
  id: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Storage structure for all app memories.
 * EntityMemory is imported from @aglit-ai/types (generated from YAML).
 */
export interface AppMemoriesStorage {
  [appId: string]: Array<{
    id: string;
    content: string;
    createdAt: string;
    updatedAt: string;
  }>;
}

/**
 * Storage structure for all website memories.
 * EntityMemory is imported from @aglit-ai/types (generated from YAML).
 */
export interface WebsiteMemoriesStorage {
  /** Key is URL path (domain + path, e.g., "github.com/user/repo") */
  [urlKey: string]: Array<{
    id: string;
    content: string;
    createdAt: string;
    updatedAt: string;
  }>;
}
