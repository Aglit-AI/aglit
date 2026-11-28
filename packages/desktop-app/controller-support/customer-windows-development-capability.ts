export type WindowsHostSourceCapability=Readonly<{sessionId:string;port:number;publicKey:string}>;
/** Installed only by the original native registered development entry. */
export function getWindowsDevelopmentSourceCapability():WindowsHostSourceCapability|undefined {
 const d=Object.getOwnPropertyDescriptor(process,Symbol.for('aglit.native-windows-shared-development-v1'));
 if(!d)return;const native=d.value,source=native?.source;if(!source)return;
 if(process.platform!=='win32'||d.writable||d.configurable||!Object.isFrozen(native)||native.kind!=='aglit-native-windows-shared-development-v1'||!Object.isFrozen(source)||Object.keys(source).sort().join(',')!=='port,publicKey,sessionId'||!/^[a-f0-9-]{36}$/.test(source.sessionId)||!Number.isInteger(source.port)||source.port<1||source.port>65535||typeof source.publicKey!=='string')throw Error('Original native Windows source capability required');return source;
}
