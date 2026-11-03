import type { RuntimeApi } from '@aglit-ai/types';
type ModelConnection = RuntimeApi.ModelConnection;
type ModelConnectionSnapshot = RuntimeApi.ModelConnectionSnapshot;
export function selectModelConnection(connections: readonly ModelConnection[], preferred: string | null, model?: string): ModelConnectionSnapshot['selection'];

export function resolveNativeModelConnection(env:Record<string,string|undefined>):{local:true;token:string;baseUrl:string};
