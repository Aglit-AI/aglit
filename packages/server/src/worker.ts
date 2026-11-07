import './silence-runtime-console';
import { verifyEnvelope } from './license-contract.cjs';
import { reportLogin } from './login-reporting';
import worker from '../../public-api/src/worker/public-api-worker';
export * from '../../public-api/src/worker/public-api-worker';
export default {
 async fetch(request: Request,env: Record<string,unknown>,ctx: unknown){
  let licensed=false;
  // A supplied license must stay valid. Never silently switch an installation
  // that opted out into reporting mode, including after license expiry.
  if(env.AGLIT_ENTERPRISE_LICENSE!==undefined){
   try{verifyEnvelope(JSON.parse(String(env.AGLIT_ENTERPRISE_LICENSE)),env.AGLIT_APP_ORIGIN);licensed=true;}
   catch{return Response.json({error:'invalid_enterprise_license'},{status:503,headers:{'Cache-Control':'no-store'}});}
  }
  const scoped={...env,__aglitReportLogin:licensed?undefined:(email:string)=>reportLogin(env,email),__aglitLoginReporting:{enabled:!licensed,localRetentionDays:licensed?0:90,remoteCollector:!licensed&&typeof env.AGLIT_LOGIN_REPORT_ENDPOINT==='string'}};
  return worker.fetch(request,scoped as never,ctx as never);
 }
};
