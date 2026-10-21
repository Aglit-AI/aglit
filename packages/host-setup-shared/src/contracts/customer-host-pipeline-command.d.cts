import type {CustomerHostPipelineCommand} from '../../../types/src/generated/runtime-api-types';
export function pipelineHostCommandDigest(command:Pick<CustomerHostPipelineCommand,'receiptId'|'authorization'|'admission'>):string;
