import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { container, singleton } from 'tsyringe';
import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { getToolSchema } from '@aglit-ai/types';
import type { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import { deriveProviderMetadata, type ProviderTool, type ToolExecutionContext } from '../../tool-provider-types';
import { musicApiInput } from './music-api-input';
import { FileStorageManager } from '../../../core/file-storage-manager';
import { RemoteAccessService } from '../../../remote/remote-access-service';

async function signedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input,init); const url = new URL(request.url);
  if (url.protocol !== 'https:') throw new Error('Music API requires HTTPS');
  const body = Buffer.from(await request.arrayBuffer());
  const storage = container.resolve(FileStorageManager);
  const key = await fs.readFile(storage.getFullFilePath(['app-rsa-key.pem']),'utf8');
  const deviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  const timestamp = new Date().toISOString(), nonce = crypto.randomUUID(), signedPath = url.pathname + url.search;
  const digest = crypto.createHash('sha256').update(body).digest('hex');
  const canonical = `method=${request.method}\npath=${signedPath}\ntimestamp=${timestamp}\nnonce=${nonce}\ndeviceId=${deviceId}\nbodySha256=${digest}`;
  const signature = crypto.sign('RSA-SHA256',Buffer.from(canonical),{key,padding:crypto.constants.RSA_PKCS1_PADDING}).toString('base64url');
  const headers = new Headers(request.headers);
  for (const [k,v] of Object.entries({'device-id':deviceId,'request-timestamp':timestamp,'request-nonce':nonce,'signed-path':signedPath,'body-sha256':digest,'signature-version':'v1','signature-algorithm':'RSA-SHA256','request-signature':signature})) headers.set('x-aglit-'+k,v);
  return fetch(url,{method:request.method,headers,body,signal:request.signal});
}

@singleton()
export class MusicProvider implements FirstPartyToolProvider {
  name = 'music'; requiresAuth = false; // Execution still uses the runtime's registered key; API denies by default.
  getTools(): ProviderTool[] {
    const schema = getToolSchema('p1_music'); if (!schema) return [];
    return [{id:'p1_music',name:'p1_music',displayName:schema.displayName || 'Music',description:schema.description,shortDescription:'Edit and transcribe songs with asynchronous GPU jobs.',categories:schema.categories || ['App'],...deriveProviderMetadata('p1_music'),providerId:'first-party',requiresAuth:false,inputSchema:schema.inputSchema as any,outputSchema:schema.outputSchema as any}];
  }
  async executeTool(name: string, args: Record<string, any>, context?: ToolExecutionContext) {
    const error = (message: string) => ({content:[{type:'text' as const,text:message}],isError:true});
    if (name !== 'p1_music') return error('Unknown music tool');
    try {
      let body = musicApiInput(args);
      if (args.action === 'import_audio' || args.action === 'import_score') {
        const inputPath=args.audio_path??args.score_path;
        const stat = await fs.stat(inputPath);
        if (!stat.isFile() || stat.size > 30*1024*1024) throw new Error('Audio must be a file smaller than 30 MB');
        const encoded=(await fs.readFile(inputPath)).toString('base64');
        body = args.action==='import_audio'?{action:'import_audio',audio_base64:encoded}:{action:'import_score',format:args.format,data_base64:encoded};
      }
      const client = createPublicApiClient({baseUrl:process.env.AGLIT_PUBLIC_API_BASE_URL || 'https://console.aglit.ai/api',fetch:signedFetch});
      const result = await client.invoke('/users/me/music',body as any,{signal:context?.abortSignal || AbortSignal.timeout(45_000)}) as Record<string, any>;
      if (args.action === 'get_asset') {
        if (!context?.agentId || !context.sessionId || ![context.agentId,context.sessionId,args.asset_id].every(v=>/^[a-zA-Z0-9_-]+$/.test(v))) throw new Error('A scoped agent/session is required to retrieve audio');
        const storage = container.resolve(FileStorageManager);
        const output = storage.getFullFilePath(['agents',context.agentId,'sessions',context.sessionId,'artifacts','music',args.asset_id+'.'+String(result.extension??'wav').replace(/[^a-z]/g,'')]);
        await fs.mkdir(path.dirname(output),{recursive:true});await fs.writeFile(output,Buffer.from(result.audio_base64??result.data_base64,'base64'));
        delete result.audio_base64;delete result.data_base64;result.asset_path=output;if(result.format==='wav')result.audio_path=output;result.asset_url=`/session-assets/${context.agentId}/${context.sessionId}/artifacts/music/${path.basename(output)}`;
      }
      return {content:[{type:'text' as const,text:JSON.stringify(result)}],structuredContent:result};
    } catch (e) { return error(e instanceof Error ? e.message : String(e)); }
  }
}
