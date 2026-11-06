// The enterprise distribution is an API gateway. Do not embed the internal
// fleet/release UI or its precompiled private-host qualification contracts.
export const pipelineRemoteBrowserSource = 'throw new Error("Fleet management UI is unavailable in this gateway");';
export function pipelineShell(): string {
 return '<!doctype html><meta charset="utf-8"><title>Aglit</title><p>Use your authenticated device interface to manage Pipelines.</p>';
}
