import type { RuntimeApi } from '@aglit-ai/types';
type ModelConnection = RuntimeApi.ModelConnection;
type ModelConnectionSnapshot = RuntimeApi.ModelConnectionSnapshot;
export function selectModelConnection(connections: readonly ModelConnection[], preferred: string | null, model?: string): ModelConnectionSnapshot['selection'];

export function flattenModelConnections(connections: readonly ModelConnection[], model?: string): ModelConnection[];
export function resolveNativeModelConnection(env:Record<string,string|undefined>):{local:true;token:string;baseUrl:string};

export function prepareNativeCodexResumeEnvironment(env:Record<string,string|undefined>,originalProvider?:string):Record<string,string|undefined>;
