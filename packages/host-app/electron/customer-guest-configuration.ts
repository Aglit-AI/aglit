const configurationFailureCodes = ['local_customer_guest_required','invalid_guest_configuration','guest_owner_login_required','guest_automation_preparation_failed','guest_configuration_owner_changed','guest_browser_extension_disabled','guest_browser_setup_failed','guest_configuration_pending','guest_configuration_grant_unavailable','guest_default_tools_unavailable','preserved_root_configuration_mismatch','guest_configuration_unavailable','unavailable'] as const;
export type CustomerGuestConfigurationFailure = Readonly<{kind:'aglit-guest-configuration-failure-v1';action:'authorize'|'configure'|'browser-readiness';httpStatus:number;code:typeof configurationFailureCodes[number]}>;
export function customerGuestConfigurationFailure(value:unknown):CustomerGuestConfigurationFailure|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='action,code,httpStatus,kind')return;
  const item=value as CustomerGuestConfigurationFailure;
  if(item.kind!=='aglit-guest-configuration-failure-v1'||!['authorize','configure','browser-readiness'].includes(item.action)||!Number.isInteger(item.httpStatus)||item.httpStatus<400||item.httpStatus>599||!configurationFailureCodes.includes(item.code))return;
  return Object.freeze({kind:item.kind,action:item.action,httpStatus:item.httpStatus,code:item.code});
}
const configurationFailureProgram = `const failConfigurationRequest=async(res,action)=>{let code='unavailable';const reader=res.body?.getReader();let bytes=Buffer.alloc(0);try{if(reader){while(true){const part=await reader.read();if(part.done)break;if(bytes.length+part.value.length>4096){bytes.fill(0);bytes=Buffer.alloc(0);await reader.cancel();break}bytes=Buffer.concat([bytes,part.value]);}try{const value=JSON.parse(bytes.toString('utf8'));if(value&&Object.keys(value).join(',')==='error'&&${JSON.stringify(configurationFailureCodes)}.includes(value.error))code=value.error}catch{}}}catch{}finally{bytes.fill(0);reader?.releaseLock()}process.stderr.write(JSON.stringify({kind:'aglit-guest-configuration-failure-v1',action,httpStatus:res.status,code})+'\\n');throw Error()};`;

import macHostTransport from '../../host-setup-shared/src/contracts/customer-mac-host-transport.json';
export const guestProgram = (source: string) =>
  'set -eu; root="$HOME/Library/Application Support/Aglit Customer Guest"; node="$root/host-transport-v1/node"; '+
  'if test -e "$node"; then test ! -L "$node"; test "$(stat -f %u "$node")" = "$(id -u)"; '+
  'test "$(stat -f %Lp "$node")" = 700; test "$(/usr/bin/shasum -a 256 "$node" | /usr/bin/cut -d " " -f 1)" = '+
  macHostTransport.node.sha256+'; else test ! -e "$root/cli-runtime.plist"; node="$root/Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/runtime/node"; fi; '+
  '"$node" -e '+("'"+source.replace(/'/g,"'\\''")+"'");
export const guestPrelude = `const fs=require('fs'),path=require('path');const root=path.join(process.env.HOME,'Library/Application Support/Aglit Customer Guest/profile');let input='';process.stdin.on('data',b=>{input+=b;if(input.length>131072)process.exit(1)});process.stdin.on('end',async()=>{try{const data=JSON.parse(input);`;
export const guestEnd = `}catch{process.exitCode=1}});`;
export type CustomerGuestRpc = (source: string, data: object, cleanup?: boolean) => Promise<string>;

/** Shared native owner proof for both CLI harnesses; no renderer-provided principals. */
export async function configureCustomerGuest(deps: {
  rpc: CustomerGuestRpc; signal: AbortSignal; isClosed: () => boolean;
  assertLive: () => Promise<void>; assertOwner: () => Promise<unknown>;
  ownerId: string; ownerEmail?: string; localInstallationId?: string; employeeName: string; systemPrompt: string;
  provider: 'codex' | 'grok' | 'claude' | 'muse' | 'antigravity'; model: string; beforeConfigure?: () => Promise<void>;
  /** Original completed native Host receipt only; never a renderer-selected agent. */
  existingEmployeeId?: string;
}): Promise<{ employeeId: string }> {
  const rpc = deps.rpc;
  const local = deps.localInstallationId !== undefined;
  if (local ? deps.localInstallationId !== deps.ownerId || !/^[0-9a-f-]{36}$/.test(deps.localInstallationId!) : !deps.ownerEmail)
    throw new Error('Native guest ownership unavailable');
  if (deps.existingEmployeeId !== undefined) {
    const employeeId = deps.existingEmployeeId;
    if (typeof employeeId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(employeeId))
      throw new Error('Original configured employee is unavailable; reconnect this mini computer.');
    deps.signal.throwIfAborted();
    if (deps.isClosed()) throw new Error('Mini computer connection was cancelled.');
    await deps.assertLive(); await deps.assertOwner();
    deps.signal.throwIfAborted();
    if (deps.isClosed()) throw new Error('Mini computer connection was cancelled.');
    return { employeeId };
  }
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
      const output = await rpc(guestPrelude + sdk + `const res=await fetch('http://127.0.0.1:49117/customer-guest/configuration',{method:'POST',headers:{'content-type':'application/json','x-aglit-sdk-authorization':cfg.token},body:JSON.stringify(data)});if(!res.ok)await failConfigurationRequest(res,'configure');const result=await res.json();if(Object.keys(result).sort().join(',')!=='${local ? 'employeeId,configured,local_installation_id' : 'employeeId,configured,ownerId'}'||result.configured!==true||typeof result.employeeId!=='string'||typeof result.${local ? 'local_installation_id' : 'ownerId'}!=='string')throw Error();process.stdout.write(JSON.stringify(result));` + guestEnd,
        { action: 'configure', grantId: authority.grantId, employeeName: deps.employeeName,
          systemPrompt: deps.systemPrompt, provider: deps.provider, model: deps.model });
      const result = JSON.parse(output);
      if ((local ? result.local_installation_id !== deps.localInstallationId : result.ownerId !== deps.ownerId) || !/^[0-9a-f-]{36}$/.test(result.employeeId))
        throw new Error('Guest configuration unavailable');
      await deps.assertOwner(); await deps.assertLive();
      deps.signal.throwIfAborted();
      if (deps.isClosed()) throw new Error('Mini computer configuration was cancelled.');
      return { employeeId: result.employeeId as string };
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
