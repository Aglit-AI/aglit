import { BrowserContext, Page, Browser, Video } from 'playwright';

export interface NetworkLogEntry {
  id: string;
  timestamp: number;
  url: string;
  method: string;
  status?: number;
  requestHeaders?: any;
  responseHeaders?: any;
  resourceType: string;
  size?: number;
  timing?: any;
  requestBody?: string;
  responseBody?: string;
  error?: string;
}

export interface ConsoleLogEntry {
  timestamp: number;
  type: string;
  text: string;
  location?: string;
  args?: any[];
}

export interface VideoRecordingState {
  isRecording: boolean;
  recordingPath?: string;
  startTime?: number;
  video?: Video;
}

export interface BrowserScreenshotMetadata {
  timestamp: Date;
  hostname?: string | null;
  url?: string | null;
  filePath: string;
}

export interface BrowserSession {
  browser?: Browser;  // Optional for persistent context mode
  context: BrowserContext;
  page: Page;
  sessionId: string;
  profileMode: 'existing' | 'dedicated' | 'isolated';
  networkLogs: NetworkLogEntry[];
  consoleLogs: ConsoleLogEntry[];
  videoRecording?: VideoRecordingState;
  agentId?: string; // For agent-specific session isolation
  screenshots?: BrowserScreenshotMetadata[];
  lastScreenshotPath?: string;
  lastScreenshotAt?: Date;
  latestScreenshotMetadata?: BrowserScreenshotMetadata;
}

export interface ElementSemantics {
  semanticRole: string;
  functionalPurpose: string;
  contentContext: string;
  visualHierarchy: string;
  description: string;
}

export interface ClassifiedElement {
  element: any; // Playwright ElementHandle
  semantics: ElementSemantics;
  selector: string;
  confidence: number;
  matchingKeywords: string[];
}
