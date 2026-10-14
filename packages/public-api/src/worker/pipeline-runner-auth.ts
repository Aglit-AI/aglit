import type { PipelineEnv } from './pipeline-state';
export type PipelineRunnerScope = 'build-runner' | 'runner';
export const runnerCredentialDigest = async (value: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
export async function pipelineRunnerScope(request: Request, env: PipelineEnv): Promise<PipelineRunnerScope | null> {
  const pathname=new URL(request.url).pathname;
  if (!(pathname==='/api/pipeline/runner' && request.method==='POST' || pathname==='/api/pipeline/runner/connection' &&
      request.method==='GET' && request.headers.get('Upgrade')?.toLowerCase()==='websocket')) return null;
  const supplied = await runnerCredentialDigest(request.headers.get('authorization') || '');
  for (const [scope, token] of [['build-runner', env.PIPELINE_BUILD_TOKEN], ['runner', env.PIPELINE_RUNNER_TOKEN]] as const) {
    if (!token) continue;
    const expected = await runnerCredentialDigest('Bearer ' + token);
    let difference = 0; for (let i = 0; i < supplied.length; i++) difference |= supplied.charCodeAt(i) ^ expected.charCodeAt(i);
    if (difference === 0) return scope;
  }
  return null;
}
