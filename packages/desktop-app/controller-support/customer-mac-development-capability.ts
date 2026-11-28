import {app} from 'electron';

export type MacDevelopmentSourceCapability=Readonly<{kind:'aglit-signed-mac-host-source-v1';sessionId:string;port:number;publicKey:string}>;

/** Granted by the sealed Mac entry after actual Apple Development admission. */
export function getMacDevelopmentSourceCapability():MacDevelopmentSourceCapability|undefined {
 const descriptor=Object.getOwnPropertyDescriptor(process,Symbol.for('aglit.signed-mac-host-source-v1'));
 if(!descriptor)return;
 const value=descriptor.value;
 if(process.platform!=='darwin'||!(process as NodeJS.Process&{mas?:boolean}).mas||!app.isPackaged||
  descriptor.writable||descriptor.configurable||!Object.isFrozen(value)||
  !value||Object.keys(value).sort().join(',')!=='kind,port,publicKey,sessionId'||value.kind!=='aglit-signed-mac-host-source-v1'||
  !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.sessionId)||
  !Number.isSafeInteger(value.port)||value.port<1||value.port>65535||typeof value.publicKey!=='string'||Buffer.from(value.publicKey,'base64').length!==44)
  throw Error('The signed Mac development source capability changed');
 return value;
}

/** Resume the sealed source observer after the original controller vetoes Quit. */
export async function resumeMacDevelopmentSourceAfterQuitVeto(capability:MacDevelopmentSourceCapability):Promise<void> {
 if(getMacDevelopmentSourceCapability()!==capability)throw Error('Original signed development source required');
 const descriptor=Object.getOwnPropertyDescriptor(process,Symbol.for('aglit.signed-mac-host-source-lifecycle-v1'));
 // Older sealed development shells have no resumable lifecycle handshake.
 if(!descriptor)return;
 const value=descriptor.value;
 if(descriptor.writable||descriptor.configurable||!value||!Object.isFrozen(value)||
  Object.keys(value).sort().join(',')!=='capability,resumeAfterQuitVeto'||value.capability!==capability||typeof value.resumeAfterQuitVeto!=='function')
  throw Error('The signed Mac development lifecycle changed');
 await value.resumeAfterQuitVeto(capability);
}
