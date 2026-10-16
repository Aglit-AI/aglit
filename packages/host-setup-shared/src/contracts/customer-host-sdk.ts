export type CustomerHostConnectionState = {version:1;state:'setup'|'ready'|'unavailable'};
export type CustomerHostRequest = {version:1;operationId:string;pathParams:Record<string,string>;query:Record<string,string|string[]>;body?:unknown};
export type CustomerHostResponse = {status:number;headers:Record<string,string>;bodyBase64:string};
export type CustomerHostStreamEvent = {type:'open';status:number;headers:Record<string,string>}|{type:'data';bytesBase64:string}|{type:'end'}|{type:'error'};
