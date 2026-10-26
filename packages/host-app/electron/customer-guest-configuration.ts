const configurationFailureCodes = ['local_customer_guest_required','invalid_guest_configuration','guest_configuration_owner_changed','guest_browser_extension_disabled','guest_browser_setup_failed','guest_configuration_pending','guest_configuration_grant_unavailable','guest_default_tools_unavailable','preserved_root_configuration_mismatch','guest_configuration_unavailable','unavailable'] as const;
export type CustomerGuestConfigurationFailure = Readonly<{kind:'aglit-guest-configuration-failure-v1';action:'authorize'|'configure'|'browser-readiness';httpStatus:number;code:typeof configurationFailureCodes[number]}>;
export function customerGuestConfigurationFailure(value:unknown):CustomerGuestConfigurationFailure|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='action,code,httpStatus,kind')return;
  const item=value as CustomerGuestConfigurationFailure;
  if(item.kind!=='aglit-guest-configuration-failure-v1'||!['authorize','configure','browser-readiness'].includes(item.action)||!Number.isInteger(item.httpStatus)||item.httpStatus<400||item.httpStatus>599||!configurationFailureCodes.includes(item.code))return;
  return Object.freeze({kind:item.kind,action:item.action,httpStatus:item.httpStatus,code:item.code});
}
const configurationFailureProgram = `const failConfigurationRequest=async(res,action)=>{let code='unavailable';const reader=res.body?.getReader();let bytes=Buffer.alloc(0);try{if(reader){while(true){const part=await reader.read();if(part.done)break;if(bytes.length+part.value.length>4096){bytes.fill(0);bytes=Buffer.alloc(0);await reader.cancel();break}bytes=Buffer.concat([bytes,part.value]);}try{const value=JSON.parse(bytes.toString('utf8'));if(value&&Object.keys(value).join(',')==='error'&&${JSON.stringify(configurationFailureCodes)}.includes(value.error))code=value.error}catch{}}}catch{}finally{bytes.fill(0);reader?.releaseLock()}process.stderr.write(JSON.stringify({kind:'aglit-guest-configuration-failure-v1',action,httpStatus:res.status,code})+'\\n');throw Error()};`;

export const guestProgram = (source: string) => '"$HOME/Library/Application Support/Aglit Customer Guest/Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/runtime/node" -e ' + ("'" + source.replace(/'/g, "'\\''") + "'");
export const guestPrelude = `const fs=require('fs'),path=require('path');const root=path.join(process.env.HOME,'Library/Application Support/Aglit Customer Guest/profile');let input='';process.stdin.on('data',b=>{input+=b;if(input.length>131072)process.exit(1)});process.stdin.on('end',async()=>{try{const data=JSON.parse(input);`;
export const guestEnd = `}catch{process.exitCode=1}});`;
export type CustomerGuestRpc = (source: string, data: object, cleanup?: boolean) => Promise<string>;

/** Shared native owner proof for both CLI harnesses; no renderer-provided principals. */
export async function configureCustomerGuest(deps: {
  rpc: CustomerGuestRpc; signal: AbortSignal; isClosed: () => boolean;
  assertLive: () => Promise<void>; assertOwner: () => Promise<unknown>;
  ownerId: string; ownerEmail?: string; localInstallationId?: string; employeeName: string; systemPrompt: string;
  provider: 'codex' | 'grok' | 'gemini' | 'claude' | 'muse' | 'antigravity'; model: string; beforeConfigure?: () => Promise<void>;
}): Promise<{ agentId: string }> {
  const rpc = deps.rpc;
  const local = deps.localInstallationId !== undefined;
  if (local ? deps.localInstallationId !== deps.ownerId || !/^[0-9a-f-]{36}$/.test(deps.localInstallationId!) : !deps.ownerEmail)
    throw new Error('Native guest ownership unavailable');
  const sdk = `const file=path.join(root,'ipc/sdk-ipc.json');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let cfg;try{const st=fs.fstatSync(fd);if(!st.isFile()||st.uid!==process.getuid()||(st.mode&63)||st.size>16384)throw Error();cfg=JSON.parse(fs.readFileSync(fd,'utf8'))}finally{fs.closeSync(fd)}if(typeof cfg.token!=='string'||!cfg.token)throw Error();`+configurationFailureProgram;
  while (!deps.isClosed() && !deps.signal.aborted) {
    await deps.assertLive(); await deps.assertOwner();
    let authority: { pending?: boolean; ownerId?: string; ownerEmail?: string; local_installation_id?: string; grantId?: string };
    try {
      const output = await rpc(guestPrelude + sdk + `const res=await fetch('http://127.0.0.1:49117/customer-guest/configuration',{method:'POST',headers:{'content-type':'application/json','x-aglit-sdk-authorization':cfg.token},body:JSON.stringify({action:'authorize'}),signal:AbortSignal.timeout(8000)});if([401,404,503].includes(res.status)){process.stdout.write(JSON.stringify({pending:true}));return}if(!res.ok)await failConfigurationRequest(res,'authorize');const result=await res.json();if(Object.keys(result).sort().join(',')!=='${local ? 'grantId,local_installation_id' : 'grantId,ownerEmail,ownerId'}'||typeof result.${local ? 'local_installation_id' : 'ownerId'}!=='string'||typeof result.grantId!=='string')throw Error();process.stdout.write(JSON.stringify(result));` + guestEnd, {});
      authority = JSON.parse(output);
    } catch(error) { if(error instanceof Error&&customerGuestConfigurationFailure(Object.getOwnPropertyDescriptor(error,'configurationFailure')?.value))throw error; authority = { pending: true }; }
    if (!authority.pending) {
      if ((local ? authority.local_installation_id !== deps.localInstallationId : authority.ownerId !== deps.ownerId || authority.ownerEmail !== deps.ownerEmail) ||
          typeof authority.grantId !== 'string' || !/^[0-9a-f-]{36}$/.test(authority.grantId))
        throw new Error('Guest ownership does not match this mini computer');
      await deps.assertOwner(); await deps.assertLive();
      await deps.beforeConfigure?.();
      await deps.assertOwner(); await deps.assertLive();
      const output = await rpc(guestPrelude + sdk + `const res=await fetch('http://127.0.0.1:49117/customer-guest/configuration',{method:'POST',headers:{'content-type':'application/json','x-aglit-sdk-authorization':cfg.token},body:JSON.stringify(data)});if(!res.ok)await failConfigurationRequest(res,'configure');const result=await res.json();if(Object.keys(result).sort().join(',')!=='${local ? 'agentId,configured,local_installation_id' : 'agentId,configured,ownerId'}'||result.configured!==true||typeof result.agentId!=='string'||typeof result.${local ? 'local_installation_id' : 'ownerId'}!=='string')throw Error();process.stdout.write(JSON.stringify(result));` + guestEnd,
        { action: 'configure', grantId: authority.grantId, employeeName: deps.employeeName,
          systemPrompt: deps.systemPrompt, provider: deps.provider, model: deps.model });
      const result = JSON.parse(output);
      if ((local ? result.local_installation_id !== deps.localInstallationId : result.ownerId !== deps.ownerId) || !/^[0-9a-f-]{36}$/.test(result.agentId))
        throw new Error('Guest configuration unavailable');
      await deps.assertOwner(); await deps.assertLive();
      // Installation can take minutes after configuration. Do not retain the
      // one-use grant or expose chat while the official extension is pending.
      while (!deps.isClosed() && !deps.signal.aborted) {
        await deps.assertOwner(); await deps.assertLive();
        const output = await rpc(guestPrelude + sdk + `let res;try{res=await fetch('http://127.0.0.1:49117/customer-guest/configuration',{method:'POST',headers:{'content-type':'application/json','x-aglit-sdk-authorization':cfg.token},body:JSON.stringify({action:'browser-readiness'}),signal:AbortSignal.timeout(15000)});}catch(error){if(error?.name!=='TimeoutError')throw error;process.stdout.write(JSON.stringify({ready:false}));return}if(res.status===503){process.stdout.write(JSON.stringify({ready:false}));return}if(!res.ok)await failConfigurationRequest(res,'browser-readiness');const status=await res.json();if(Object.keys(status).join(',')!=='ready'||typeof status.ready!=='boolean')throw Error();process.stdout.write(JSON.stringify(status));` + guestEnd, {});
        const status = JSON.parse(output);
        await deps.assertOwner(); await deps.assertLive();
        deps.signal.throwIfAborted();
        if (deps.isClosed()) break;
        if (status.ready === true) return { agentId: result.agentId as string };
        await new Promise<void>(resolve => {
          const resume = () => { clearTimeout(timer); deps.signal.removeEventListener('abort', resume); resolve(); };
          const timer = setTimeout(resume, 2000);
          deps.signal.addEventListener('abort', resume, { once: true });
          if (deps.signal.aborted) resume();
        });
      }
      throw new Error('Mini computer browser setup was cancelled.');
    }
    await new Promise<void>(resolve => {
      const resume = () => { clearTimeout(timer); deps.signal.removeEventListener('abort', resume); resolve(); };
      const timer = setTimeout(resume, 2000);
      deps.signal.addEventListener('abort', resume, { once: true });
      if (deps.signal.aborted) resume();
    });
  }
  throw new Error('Mini computer configuration could not finish. Stop setup and try again.');
}
