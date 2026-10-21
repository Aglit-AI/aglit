export type LegacyPipelineIdentity={deviceId:string;configPath?:string;migrationReady?:(pipeline:{repositoryUrl?:string})=>boolean};
export function isOriginalRepository(url:unknown):boolean;
export function createLegacyPipelineCustody(identity:LegacyPipelineIdentity):{
 policy(pipeline:{repositoryUrl?:string}):{allowed:boolean;reason?:string};
 nativeEnvironment(input:{repositoryUrl?:string;packagePath:string;sourceCommit:string;node:{platform?:string;branch:string}}):Record<string,string>;
 close():void;
 inspect():{deviceId:string;physicalHost:string;config:unknown;handoffHeld:boolean};
};
