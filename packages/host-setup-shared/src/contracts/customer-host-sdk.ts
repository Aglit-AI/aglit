import type {CustomerHostDiagnosticBinding} from './customer-host-diagnostic-binding';
export type CustomerHostConnectionState = {version:1;state:'setup'|'ready'|'unavailable';capabilities?:{diagnosticBinding:1;controlTransportEpoch:1};diagnosticTargetReady?:true};
export type CustomerHostRequest = {version:1;operationId:string;pathParams:Record<string,string>;query:Record<string,string|string[]>;body?:unknown;diagnosticBinding?:CustomerHostDiagnosticBinding};
export type CustomerHostResponse = {status:number;headers:Record<string,string>;bodyBase64:string};
export type CustomerHostStreamEvent = {type:'open';status:number;headers:Record<string,string>}|{type:'data';bytesBase64:string}|{type:'end'}|{type:'error'};

export type CustomerHostVoiceQuery={agentId:string;sessionId?:string;clientInstanceId?:string};
export type CustomerHostVoiceFrame={text:string}|{bytesBase64:string};
export type CustomerHostVoiceEvent={type:'open'}|{type:'message';text:string}|{type:'message';bytesBase64:string}|{type:'close';code:number}|{type:'error'};
