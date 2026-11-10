import type { CodexAdapter, CodexUserInputRequest, CodexUserInputResponse } from './codex-adapter.cjs';
import type { ProviderRpcMessage } from './rpc.cjs';
export type CodexTurnEvent =
  | { type: 'text_delta'; delta: string; id?: string }
  | { type: 'message'; id: string; text: string; phase?: string; threadId?: string; turnId?: string }
  | { type: 'reasoning'; id: string; text: string };
export function runCodexTurn<Event extends { type: string } = CodexTurnEvent>(options: {
  harness: CodexAdapter;
  threadId: string;
  clientUserMessageId?: string;
  additionalContext?: Record<string, unknown>;
  signal: AbortSignal;
  subscribe(listener: (message: ProviderRpcMessage) => void): () => void;
  reply(id: string | number, result?: unknown): Promise<void>;
  publish?(event: CodexTurnEvent | Event): Promise<void>;
  requestUserInput?(request: CodexUserInputRequest, signal: AbortSignal): Promise<CodexUserInputResponse>;
  handleServerRequest?(message: ProviderRpcMessage, signal: AbortSignal, publish: (event: CodexTurnEvent | Event) => Promise<void>): Promise<unknown>;
  progress?(): void;
  firstResponse?(): void;
  started?(turnId: string): void;
  followUp?(send: (text: string, clientMessageId: string) => Promise<boolean>): () => void;
  message?(text: string): void;
  interrupted?(): void;
  timeoutMs?: number;
} & ({ text: string; input?: never; observeTurnId?: never } | { input: unknown[]; text?: never; observeTurnId?: never } | { observeTurnId: string; text?: never; input?: never })): Promise<string>;
export function createCodexTurnEventBroker(options: {
  threadId: string; current(): boolean;
  rejectCall(message: ProviderRpcMessage): void; failed(): void;
}): {
  receive(message: ProviderRpcMessage): void;
  subscribe(turnId: string, listener: (message: ProviderRpcMessage) => void): () => void;
  close(): void;
};
