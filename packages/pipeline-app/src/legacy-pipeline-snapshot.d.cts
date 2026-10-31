import type {RecordedExecutionProvenance} from './legacy-pipeline-execution-version.cjs';
export interface LegacySnapshotDatabase {
  prepare(sql: string): {all(...parameters: unknown[]): Record<string, unknown>[]};
}
export interface LegacySnapshotConfig {
  stateDirectory: string;
  targets: Array<{id: string; package: string; directory: string}>;
}
export interface LegacyPipelineSnapshot {
  readonly version: 1;
  readonly runnerId?: 'agle'|'eglit';
  readonly sourceDeviceId?: '6274c588cc041450'|'ecc0ab8810cb1ebf';
  readonly sha256: string;
  readonly targets: readonly Readonly<{id: string; package: string; directory: string}>[];
  readonly targetStates: readonly Readonly<{targetId: string; path: string; available: boolean; sha256: string | null; sourceCommit: string | null; buildRequestId: string | null; generationSource: string | null}>[];
  readonly dispatch: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;
  readonly recovery: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;
  readonly build: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;
  readonly files: readonly Readonly<{path: string; sha256: string; bytes: number; provenance: string; value: Readonly<Record<string, unknown>>}>[];
  readonly executions: readonly Readonly<{execution: unknown; provenance: Readonly<RecordedExecutionProvenance>}>[];
  readonly unavailableHistoricalStates?: readonly Readonly<{targetId:string;path:string;provenance:string}>[];
  readonly closedBuildIntents?: readonly Readonly<{targetId:string;requestId:string;sourceCommit:string;stateSha256:string;dispatchAttemptId:string;workerPid:number;workerBirth:string;finishedAt:string}>[];
  readonly blockers: readonly Readonly<Record<string, unknown>>[];
  readonly totals: Readonly<{bytes: number; rows: number; paths: number}>;
}
/** Caller must already fence native admission and hold these existing handles. No database or service is opened or changed. */
export function readLegacyPipelineSnapshot(input: {
  config: LegacySnapshotConfig;
  dispatchDatabase: LegacySnapshotDatabase;
  recoveryDatabase: LegacySnapshotDatabase;
  buildDatabase: LegacySnapshotDatabase;
}): LegacyPipelineSnapshot;
