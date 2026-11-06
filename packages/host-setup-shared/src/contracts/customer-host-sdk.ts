import type {CustomerHostDiagnosticBinding} from './customer-host-diagnostic-binding';
export type CustomerHostConnectionState = {version:1;state:'setup'|'ready'|'unavailable'|'disconnected';capabilities?:{diagnosticBinding:1;controlTransportEpoch:1};diagnosticTargetReady?:true};
/** Explicit user intent only; no VM selection, enrollment or lifetime authority. */
export type CustomerHostConnectAction = {action:'connect'};
export type CustomerHostRequest = {version:1;operationId:string;pathParams:Record<string,string>;query:Record<string,string|string[]>;body?:unknown;chatRead?:true;diagnosticBinding?:CustomerHostDiagnosticBinding};
/** Opaque, memory-only presentation scope. It is never guest authorization. */
export type CustomerHostChatReadScope = {kind:'customer-host';namespace:string;epoch:number};
/** Presentation partition for already-authorized decoded media; grants no operation or data access. */
export type CustomerHostMediaReadScope = {kind:'customer-host-media';namespace:string;epoch:number};
export type CustomerHostChatReadReceipt = CustomerHostChatReadScope & {deviceId:string;employeeId:string;sessionId:string;workspaceId:string|null};
export type CustomerHostResponse = {status:number;headers:Record<string,string>;bodyBase64:string;chatReadReceipt?:CustomerHostChatReadReceipt};
export type CustomerHostStreamEvent = {type:'open';status:number;headers:Record<string,string>}|{type:'data';bytesBase64:string}|{type:'end'}|{type:'error'};

export type CustomerHostVoiceQuery={employeeId:string;sessionId?:string;clientInstanceId?:string};
export type CustomerHostVoiceFrame={text:string}|{bytesBase64:string};
export type CustomerHostVoiceEvent={type:'open'}|{type:'message';text:string}|{type:'message';bytesBase64:string}|{type:'close';code:number}|{type:'error'};

/** Capability is request intent only; false preserves the ordinary fresh-read path. */
export type CustomerHostChatReadCapability = boolean;
