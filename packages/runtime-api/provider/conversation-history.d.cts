import type { SessionMessage } from '@aglit-ai/types';
export type HistoryWindow = { limit?: number; offset?: number };
export type HistoryPage<T> = { items: T[]; hasOlder: boolean; nextOffset: number };
export function messageIdentityKey(message: SessionMessage): string;
export function isTimelineReasoningMessage(message: SessionMessage): boolean;
export function isTimelinePrimaryCard(message: SessionMessage): boolean;
export function paginateFromNewest<T>(items: T[], options: HistoryWindow): HistoryPage<T>;
export function paginatePrimaryTimelineMessages(messages: SessionMessage[], options: HistoryWindow): HistoryPage<SessionMessage> & { totalPrimary: number };
