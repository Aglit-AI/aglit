import type {CustomerHostPipelineCommand} from '../../types/src/generated/runtime-api-types';
export interface PhysicalPipelineLedgerRecord {
 readonly sequence:number;
 readonly ownerSha256:string;
 readonly command:CustomerHostPipelineCommand;
 readonly commandSha256:string;
 readonly retainedAt:string;
}
/** Private metadata ledger only. Neither a retained delivery nor its digest is an execution grant. */
export function createPhysicalPipelineLedger(input:{stateRoot:string;assertOwner():Promise<void>;ownerSha256:string}):Promise<{
 leaseId:string;
 retainCommand(command:CustomerHostPipelineCommand,context:{ownerSha256:string}):Promise<PhysicalPipelineLedgerRecord>;
 getCommand(receiptId:string):Promise<PhysicalPipelineLedgerRecord|null>;
 listCommands(options?:{after?:number;limit?:number}):Promise<{records:PhysicalPipelineLedgerRecord[];hasMore:boolean;nextCursor:number|null}>;
 close():Promise<void>;
}>;
/** Concrete original Windows custody module is mandatory; this accepts no allow callback. */
export function createPhysicalPipelineExecutor(input:{stateRoot:string;assertOwner():Promise<void>;certificatePath:string;onError?:(error:unknown)=>void}):Promise<{
 leaseId:string;
 advance(command:CustomerHostPipelineCommand,checkpoint:()=>Promise<void>):Promise<{receipt:import('../../types/src/generated/runtime-api-types').PipelineNativeReceipt;log:import('../../types/src/generated/runtime-api-types').PipelineNativeLog}|null>;
 close():Promise<void>;
}>;
