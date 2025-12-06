/**
 * Session Todo Types
 *
 * Types for the session-level todo list system that tracks task completion
 * with visual proof requirements.
 */

import type { LiveStreamFrameEntry, VisualFrame, TerminalFrame } from './live-stream-types';

/**
 * Reference to a visual proof asset (screenshot, frame, or recording)
 */
export interface TodoProofAsset {
  /** Type of proof asset */
  type: 'visual_frame' | 'terminal_frame' | 'session_recording' | 'screenshot';

  /**
   * Path to the asset (aglit-session:// URI or absolute path)
   */
  path: string;

  /**
   * Timestamp when the proof was captured (ms since epoch)
   */
  timestamp: number;

  /**
   * Stream ID if this proof came from a live stream
   */
  streamId?: string;

  /**
   * Human-readable description of what this proof shows
   */
  description?: string;

  /**
   * The actual frame data if available (for embedding in results)
   */
  frame?: LiveStreamFrameEntry;
}

/**
 * Status of a todo item
 */
export type TodoItemStatus = 'pending' | 'in_progress' | 'completed' | 'not_possible';

/**
 * A single todo item in the session todo list
 */
export interface SessionTodoItem {
  /**
   * Unique identifier for this todo item
   */
  id: string;

  /**
   * The task description
   */
  content: string;

  /**
   * Current status of the todo
   */
  status: TodoItemStatus;

  /**
   * When the todo was created (ISO timestamp)
   */
  createdAt: string;

  /**
   * When the todo was last updated (ISO timestamp)
   */
  updatedAt: string;

  /**
   * When the todo was marked as completed or not_possible (ISO timestamp)
   */
  completedAt?: string;

  /**
   * Proof that the todo was completed.
   * Required when marking as 'completed'.
   */
  proofAsset?: TodoProofAsset;

  /**
   * Reason why the todo cannot be completed.
   * Required when marking as 'not_possible'.
   */
  reasonNotPossible?: string;

  /**
   * Optional notes or context about the todo
   */
  notes?: string;

  /**
   * Parent todo ID for nested/subtasks
   */
  parentId?: string;

  /**
   * Order index for sorting
   */
  order?: number;
}

/**
 * The complete todo list for a session
 */
export interface SessionTodoList {
  /**
   * Session ID this todo list belongs to
   */
  sessionId: string;

  /**
   * Agent ID
   */
  agentId: string;

  /**
   * All todo items
   */
  items: SessionTodoItem[];

  /**
   * When the todo list was created (ISO timestamp)
   */
  createdAt: string;

  /**
   * When the todo list was last updated (ISO timestamp)
   */
  updatedAt: string;
}

/**
 * Summary of todo list completion status
 */
export interface TodoListSummary {
  /** Total number of todos */
  total: number;

  /** Number of pending todos */
  pending: number;

  /** Number of in-progress todos */
  inProgress: number;

  /** Number of completed todos */
  completed: number;

  /** Number of todos marked as not possible */
  notPossible: number;

  /** Whether all todos are resolved (completed or not_possible) */
  allResolved: boolean;

  /** List of unresolved todo IDs */
  unresolvedIds: string[];

  /** List of unresolved todo contents for display */
  unresolvedItems: Array<{ id: string; content: string; status: TodoItemStatus }>;
}

/**
 * Input for adding todo items
 */
export interface AddTodoItemsInput {
  /** Array of todo descriptions to add */
  items: string[];

  /** Optional parent ID for subtasks */
  parentId?: string;
}

/**
 * Input for marking a todo as complete
 */
export interface MarkTodoCompleteInput {
  /** ID of the todo to mark as complete */
  todoId: string;

  /**
   * Proof that the todo was completed.
   * Either proofAsset OR reasonNotPossible must be provided.
   */
  proofAsset?: {
    /** Type of proof */
    type: 'visual_frame' | 'terminal_frame' | 'session_recording' | 'screenshot';

    /** Path to the proof asset */
    path: string;

    /** Description of what this proof shows */
    description?: string;

    /** Stream ID if from a live stream */
    streamId?: string;
  };

  /**
   * Reason why the task cannot be completed.
   * Only valid when marking as 'not_possible'.
   */
  reasonNotPossible?: string;

  /** Optional notes about completion */
  notes?: string;
}

/**
 * Result of the finalize task check
 */
export interface TodoCompletionCheck {
  /** Whether all todos are resolved */
  canFinalize: boolean;

  /** Summary of the todo list */
  summary: TodoListSummary;

  /** Error message if cannot finalize */
  error?: string;

  /** Suggested action if cannot finalize */
  suggestion?: string;
}
