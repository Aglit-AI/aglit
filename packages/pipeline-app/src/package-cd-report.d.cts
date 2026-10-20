import type { components } from '@aglit-ai/types/generated/public-api-types';
export function parsePackageCdReport(text: string): components['schemas']['PipelinePackageCdReport'];
export function parseMobileStoreObservations(value: unknown): components['schemas']['PipelineMobileStoreObservation'][];
export function packageCdGateKey(key: string, targetId: string, stage: string): string;
export function parsePackageCdGate(text: string | null): components['schemas']['PipelinePackageCdGateValue'];
export function parsePackageCdGateChange(value: unknown): components['schemas']['PipelinePackageCdGateChange'];
export function packageCdGateStages(target: components['schemas']['PipelinePackageCdTarget']): string[];

export type PackageCdReportSource = { key: 'package-cd:agle' | 'package-cd:eglit'; platform: 'darwin' | 'win32' };
export const packageCdReportSources: readonly Readonly<PackageCdReportSource>[];

export const packageCdRunner: Readonly<{
  id: 'eglit'; key: 'package-cd:eglit'; platform: 'win32';
  origin: 'https://pipelines.aglit.ai'; credentialKey: 'package-cd-credential:eglit';
  targets: Readonly<Record<string, string>>; stages: readonly string[];
}>;
export const packageCdRunnerToken: RegExp;
export function parsePackageCdRunnerReport(text: string): components['schemas']['PipelinePackageCdReport'];
export function parsePackageCdRunnerGate(text: string): components['schemas']['PipelinePackageCdGateValue'];

export type PackageCdRecoveryRequest = {
  requestId: string; action: 'retry'; targetId: string; sourceCommit: string;
  stage: string; failedAt: string; requestedAt: string;
};
export type PackageCdRecoveryStatus = {
  requestId: string; status: 'running' | 'deferred' | 'completed' | 'blocked'; requestedAt: string;
  reason?: 'interrupted' | 'stale-state' | 'source-changed' | 'configuration-changed' | 'retry-failed';
  completedAt?: string;
};
export function packageCdRecoveryKey(key: string, targetId: string): string;
export function parsePackageCdRecoveryRequest(text: string): PackageCdRecoveryRequest | null;
export function parsePackageCdRecoveryStatus(value: unknown): PackageCdRecoveryStatus;

export type PackageCdBuildRequest = components['schemas']['PipelinePackageCdBuildRequest'];
export function packageCdBuildKey(key: string, targetId: string): string;
export function parsePackageCdBuildRequest(text: string): PackageCdBuildRequest | null;
export function parsePackageCdBuildStatus(value: unknown): components['schemas']['PipelinePackageCdBuildState'];
export function parseRetainedFailure(value: unknown): components['schemas']['PipelinePackageCdRetainedFailure'];

export function parsePipelineRun(value: unknown): components['schemas']['PipelineRun'];
export function parsePipelineStepAttempt(value: unknown): components['schemas']['PipelineStepAttempt'];
export function parsePipelineExecution(value: unknown): components['schemas']['PipelineExecution'];
export function parsePipelineRunPacket(text: string): components['schemas']['PipelineRunPacket'];
export function parsePipelineRunIndex(value: unknown): components['schemas']['PipelineRunIndex'];
export function parsePipelineCurrent(value: unknown): components['schemas']['PipelineCurrent'];
export function parsePipelineLogPacket(text: string): components['schemas']['PipelineLogPacket'];
export function pipelineRunKey(runId: string): string;
export function pipelineRunIndexKey(run: components['schemas']['PipelineRun']): string;
export function pipelineCurrentKey(pipelineId: string): string;
export function pipelineLogKey(runId: string, attemptId: string): string;
