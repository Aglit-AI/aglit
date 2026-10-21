import {Router} from 'express';
import {RuntimeApiEndpoint,RUNTIME_API_ROUTE_DEFS} from '@aglit-ai/types/generated/runtime-api-types';
import type {parseCustomerHostPipelineExchangeInput} from '../../../../host-setup-shared/src/contracts/customer-host-pipeline-exchange';
import {standardRateLimit} from '../middleware/rate-limit-middleware';
import {getCustomerHostPipelinePrincipal} from '../middleware/customer-host-pipeline-admission';
import {getDevicePipelineRuntime} from '../services/core/device-pipeline-runtime';

/** The consolidated SDK boundary supplies the certificate-bound principal.
 * Native composition supplies its shared parser without widening API rootDir.
 * This private route is never mounted beneath Remote Access. */
export function createCustomerHostPipelineRouter(deps:{parseInput:typeof parseCustomerHostPipelineExchangeInput}){
  const router=Router();
  router.post(RUNTIME_API_ROUTE_DEFS[RuntimeApiEndpoint.EXCHANGE_CUSTOMER_HOST_PIPELINES].openApiPath,standardRateLimit,async(req,res)=>{
    const principal=getCustomerHostPipelinePrincipal(req);
    if(!principal)return res.status(403).json({error:'original_host_pipeline_scope_denied'});
    if(req.headers['content-encoding']||Object.keys(req.query).length)return res.status(400).json({error:'invalid_host_pipeline_exchange'});
    let input:ReturnType<typeof parseCustomerHostPipelineExchangeInput>;
    try{
      if(Buffer.byteLength(JSON.stringify(req.body))>2*1024*1024)throw Error();
      input=deps.parseInput(req.body);
    }catch{return res.status(400).json({error:'invalid_host_pipeline_exchange'});}
    try{
      await principal.revalidate();
      const result=await getDevicePipelineRuntime().exchangeHostPipeline(input,principal.owner,async()=>{await principal.revalidate();return true;});
      await principal.revalidate();
      res.setHeader('cache-control','no-store');
      return res.json(result);
    }catch(error){
      if((error as {status?:number})?.status===409||/\bconflict\b/i.test(error instanceof Error?error.message:''))
        return res.status(409).json({error:'original_host_pipeline_receipt_conflict'});
      return res.status(503).json({error:'original_host_pipeline_custody_unavailable'});
    }
  });
  return router;
}
