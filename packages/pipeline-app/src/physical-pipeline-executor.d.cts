import type {CustomerHostPipelineCommand} from '../../types/src/generated/runtime-api-types';
export interface PhysicalPipelineLedgerRecord {
 readonly sequence:number;
 readonly ownerSha256:string;
 readonly command:CustomerHostPipelineCommand;
 readonly commandSha256:string;
 readonly retainedAt:string;
}
/** Private metadata ledger only. Neither a retained delivery nor its digest is an execution grant. */
export function createPhysicalPipelineLedger(input:{stateRoot:string;assertOwner():Promise<void>}):Promise<{
 leaseId:string;
 retainCommand(command:CustomerHostPipelineCommand,context:{ownerSha256:string}):Promise<PhysicalPipelineLedgerRecord>;
 getCommand(receiptId:string):Promise<PhysicalPipelineLedgerRecord|null>;
 listCommands(options?:{after?:number;limit?:number}):Promise<{records:PhysicalPipelineLedgerRecord[];hasMore:boolean;nextCursor:number|null}>;
 close():Promise<void>;
}>;
/** Always rejects with PHYSICAL_PIPELINE_HANDOFF_UNSUPPORTED. No process starts, claims, receipts or owner certificates are synthesized. */
export function createPhysicalPipelineExecutor(input:{stateRoot:string;assertOwner():Promise<void>;nativeAdmissionPolicy?:unknown;operatorContext?:unknown;onError?:(error:unknown)=>void}):Promise<never>;
