import type { CodexUserInputRequest, CodexUserInputResponse } from './codex-adapter.cjs';
import type { ActiveSessionSnapshot, LiveStream, SessionConversation, SessionMessage, SessionMessageAttachment, ToolExecutionRecord } from "@aglit-ai/types";
export type SessionTurnTiming = {
    mark(phase: "accepted" | "message_saved" | "runtime_ready" | "account_ready" | "thread_ready" | "turn_started" | "first_response" | "provider_complete" | "provider_error" | "complete" | "stopped" | "error"): void;
};
export type NativeSessionSnapshot = {
    version: 1;
    sessions: Array<{
        conversation: SessionConversation;
        threadId?: string;
        interrupted?: boolean;
        todos?: import("@aglit-ai/types").SessionTodoItem[];
    }>;
};
export type NativeSessionPersistence = {
    load(): Promise<unknown>;
    save(snapshot: NativeSessionSnapshot): Promise<void>;
};
export type NativeSessionEvent = {
    type: string;
    sessionId: string;
    timestamp: string;
    [key: string]: unknown;
};
export type NativeProviderEvent = {
    type: 'text_delta';
    delta: string;
} | {
    type: 'message_added';
    message: SessionMessage;
} | {
    type: 'tool_start' | 'tool_complete' | 'tool_error';
    tool: ToolExecutionRecord;
} | {
    type: 'thread';
    threadId: string;
};
export type NativeSessionRunner = {
    run(message: string, signal: AbortSignal, clientMessageId?: string, attachments?: SessionMessageAttachment[]): Promise<string | void>;
    /** False means no native input was enqueued; rejection means delivery is unconfirmed. */
    followUp?(message: string, clientMessageId: string): Promise<boolean>;
    prepareVoice?(signal: AbortSignal): Promise<string>;
    observeVoiceTurn?(turnId: string, signal: AbortSignal): Promise<string>;
    releaseVoice?(): void;
};
export type NativeSessionRunnerFactory = (session: {
    sessionId: string;
    workingDirectory?: string;
    clientMessageId?: string;
    threadId?: string;
    timing?: SessionTurnTiming;
    taskId?: string;
}, publish: (event: NativeProviderEvent) => Promise<void>) => NativeSessionRunner;
/** Native app capability. A caller-supplied agent or session ID never expands this store's scope. */
export declare class NativeSessionStore {
    readonly employeeId: string;
    readonly deviceId: string;
    private readonly state;
    private readonly persistence;
    private readonly runner;
    private readonly uuid;
    private readonly createTiming;
    private readonly approvalTimeoutMs;
    private sessions;
    private active;
    private textTurns;
    readonly eventStream: SessionEventStream;
    private writes;
    private approvals;
    private constructor();
    static mergeTool(previous: ToolExecutionRecord | undefined, next: ToolExecutionRecord): ToolExecutionRecord;
    static toolFromEntry(entry: Record<string, any>, options?: {
      sessionPath?: string; includeFullToolData?: boolean;
      normalizeMetadata?: (value: Record<string, any>) => Record<string, any>;
      presentation?: (toolName: string, metadata: Record<string, any>, meta?: Record<string, any>) => ToolExecutionRecord['presentation'];
    }): ToolExecutionRecord;
    static open(options: {
        employeeId: string;
        deviceId: string;
        state: NativeSessionStore['state'];
        persistence: NativeSessionPersistence;
        runner: NativeSessionRunnerFactory;
        uuid(): string;
        timing?: () => SessionTurnTiming;
        approvalTimeoutMs?: number;
        /** The person typing into this store's composer; saved as each user message's author. */
        userAuthor?: () => { kind: 'user'; id: string; displayName: string; email?: string } | undefined;
    }): Promise<NativeSessionStore>;
    publishLiveStream(sessionId: string, stream: LiveStream): void;
    subscribe(listener: (event: NativeSessionEvent) => void): () => void;
    private emit;
    private entry;
    private mutate;
    create(options?: { workingDirectory?: string }): Promise<SessionConversation>;
    runLocalTool<T extends { action: string }, R>(input: T, signal: AbortSignal,
        execute: (snapshot: T, present: (input: Readonly<{ action: string }>, signal: AbortSignal) => Promise<boolean>) => Promise<R>,
        onPending: (sessionId: string, id: string) => void): Promise<R>;
    requestToolApproval(sessionId: string, id: string, input: Readonly<{
        action: string;
    }>, signal: AbortSignal): Promise<boolean>;
    decideToolApproval(sessionId: string, id: string, approved: boolean): void;
    requestUserInput(sessionId: string, request: CodexUserInputRequest, signal: AbortSignal): Promise<CodexUserInputResponse>;
    decideUserInput(sessionId: string, id: string, answers: CodexUserInputResponse['answers'] | null): Promise<void>;
    isBusy(): boolean;
    todo(sessionId: string, input: unknown): Promise<Record<string, unknown>>;
    setChatTitle(sessionId: string, title: string): Promise<{
        action: string;
        success: boolean;
        title: string;
    }>;
    bindTask(sessionId: string, task: {
        id: string;
        name: string;
        ticketId: string;
    }): Promise<void>;
    receiveDelegationTicket(sessionId:string,binding:Pick<DelegationBinding,'deviceId'|'taskId'|'ticketId'|'employeeName'>):Promise<void>;
    receiveDelegationNotice(sessionId:string, message:SessionMessage):Promise<void>;
    conversation(sessionId: string): SessionConversation;
    getChatTitle(sessionId: string): string;
    chatProviderSettings(sessionId: string): import('@aglit-ai/types').ProviderModelSettings;
    setChatProviderSettings(sessionId: string, settings: import('@aglit-ai/types').ProviderModelSettings, assertCurrent?: () => void): Promise<void>;
    setVoiceMode(sessionId: string, voiceMode: boolean): Promise<void>;
    /** Native-host capability only. The store owns the original chat binding. */
    nativeThreadId(sessionId: string): string;
    prepareNativeVoiceThread(sessionId: string): Promise<string>;
    observeNativeVoiceTurn(sessionId: string, threadId: string, turnId: string): Promise<void>;
    publishNativeVoiceTranscript(sessionId: string, threadId: string, transcript: import('./codex-voice.cjs').CodexVoiceTranscript): Promise<void>;
    releaseNativeVoiceThread(sessionId: string): void;
    private attention;
    summaries(): {
        id: string;
        sessionId: string;
        employeeId: string;
        agentName: string;
        title: string;
        lastActivity: Date;
        createdAt: Date;
        updatedAt: Date;
        messageCount: number;
        toolExecutionCount: number;
        hasErrors: boolean;
        awaitingUserMessage: boolean;
        hasPendingApproval: boolean;
        pausedAction: import("@aglit-ai/types").SessionPausedAction | null;
        status: string;
        executionStatus: string;
        sessionContext: import("@aglit-ai/types").SessionContext;
    }[];
    activeSummaries(): ActiveSessionSnapshot[];
    isActive(sessionId: string): boolean;
    hasAcceptedMessage(sessionId: string, clientMessageId: string, text: string, attachments?: SessionMessageAttachment[]): boolean;
    private publish;
    private followUp;
    assertCanRun(sessionId: string, text: string): void;
    run(sessionId: string, text: string, clientMessageId?: string, accepted?: () => void, attachments?: SessionMessageAttachment[]): Promise<void>;
    close(): Promise<void>;
    stop(sessionId: string): void;
}

export class SessionEventStream {
 constructor(options?: {subscribers?: Map<string,Set<(event:Record<string,unknown>)=>void>>;epoch?:string;maxBytes?:number;maxSessionBytes?:number;maxSessions?:number});
 readonly subscribers: Map<string,Set<(event:Record<string,unknown>)=>void>>;
 capture(sessionId:string,event:Record<string,unknown>):Record<string,unknown>;
 publish(sessionId:string,event:Record<string,unknown>):boolean;
 replay(sessionId:string,cursor?:string):{events:Record<string,unknown>[];resetRequired:boolean};
 subscribe(sessionId:string,listener:(event:Record<string,unknown>)=>void,cursor?:string,liveKey?:string):{unsubscribe():void;resetRequired:boolean};
 subscribeAll(listener:(event:Record<string,unknown>)=>void):()=>void;
}
export interface SessionEventsSseLifecycleOptions<TEvent> {
  isConnectionClosed: () => boolean;
  writeEvent: (event: TEvent) => boolean;
  writeComment: () => boolean;
  cleanup: () => void;
  closeResponse: () => void;
  onWriteFailure: (error: unknown, consecutiveFailures: number, maxFailures: number) => void;
  onFailureLimit: () => void;
  maxConsecutiveFailures?: number;
}

export interface SessionEventsSseLifecycle<TEvent> {
  disconnect: (closeResponse?: boolean) => void;
  isDisconnected: () => boolean;
  writeEvent: (event: TEvent) => boolean;
  writeKeepAlive: () => boolean;
}


export function createSessionEventsSseLifecycle<TEvent>(options: SessionEventsSseLifecycleOptions<TEvent>): SessionEventsSseLifecycle<TEvent>;

export type DelegationBinding = {deviceId:string; employeeId:string; sessionId:string; taskId:string; runId:string; employeeName:string; originName:string; ticketId?:string};
export function delegationMessage(input:{senderName:string;recipientName:string;deviceId:string;employeeId:string;sessionId:string;taskId:string;ticketId?:string;message:string}):Record<string,unknown>;
export function delegationCompletion(binding:DelegationBinding,outcome:unknown):SessionMessage|null;
