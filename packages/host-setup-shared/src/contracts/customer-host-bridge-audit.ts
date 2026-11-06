export type CustomerHostControlTransport={kind:'authenticated-product-http';connectionId:string;previousConnectionId:string|null;reconnected:boolean;previousClosed:boolean};
/** Private main-process observations, not caller authority or a GUI success claim. */
export type CustomerHostBridgeIdentity={deviceId:string;deviceFingerprint:string;vmId:string;hostBinding:string;enrollmentSha256:string};
export type CustomerHostBridgeAudit=CustomerHostBridgeIdentity&{
 kind:'aglit-host-bridge-control-v1';sourceCommit:string;entrySha256:string;instanceId:string;pid:number;
 connectionId:string;connectedAt:number;executionId:string;employeeId:string;sessionId:string;
 toolName:'p1_codex_computer'|'p1_codex_browser'|'p1_terminal';action:'execute'|'capture'|'open'|'view'|'close';
 codeSha256:string|null;requestSha256:string;startedAt:number;completedAt:number;status:number;responseSha256:string;transport:CustomerHostControlTransport;
};
