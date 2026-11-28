import type {CustomerHostPipelineExchangeInput,CustomerHostPipelineExchangeResult} from '../../host-setup-shared/src/contracts/customer-host-pipeline-exchange';
import type {CustomerHostBridgeIdentity} from '../../host-setup-shared/src/contracts/customer-host-bridge-audit';
/** Main-only native relay lease. No renderer may construct this authority. */
export type CustomerHostProductConnection={url:string;token:string;nativeIdentity?:Readonly<CustomerHostBridgeIdentity>;detach?:()=>Promise<void>;renew?:()=>Promise<void>;isLive?:()=>boolean;onInvalidated?:(listener:()=>void)=>()=>void;requestNativePipelineExchange?:(input:CustomerHostPipelineExchangeInput,signal:AbortSignal)=>Promise<CustomerHostPipelineExchangeResult>};
