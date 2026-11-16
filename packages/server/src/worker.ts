import './silence-runtime-console';
import { verifyEnvelope } from './license-contract.cjs';
import { reportLogin } from './login-reporting';
import worker from '../../public-api/src/worker/public-api-worker';
export * from '../../public-api/src/worker/public-api-worker';

const stagingOrigin = 'https://staging.aglit.ai';
const stagingInstallerLocations = new Map([
  ['/install.sh', 'https://unpkg.com/@aglit-ai/cli@staging-darwin-arm64/bin/install.sh'],
  ['/install.ps1', 'https://unpkg.com/@aglit-ai/cli@staging-win32-x64/bin/install.ps1'],
]);

export default {
 async fetch(request: Request,env: Record<string,unknown>,ctx: unknown){
  let licensed=false;
  // A supplied license must stay valid. Never silently switch an installation
  // that opted out into reporting mode, including after license expiry.
  if(env.AGLIT_ENTERPRISE_LICENSE!==undefined){
   try{verifyEnvelope(JSON.parse(String(env.AGLIT_ENTERPRISE_LICENSE)),env.AGLIT_APP_ORIGIN);licensed=true;}
   catch{return Response.json({error:'invalid_enterprise_license'},{status:503,headers:{'Cache-Control':'no-store'}});}
  }
  if (env.AGLIT_APP_ORIGIN === stagingOrigin && (request.method === 'GET' || request.method === 'HEAD')) {
    const url = new URL(request.url);
    const location = url.origin === stagingOrigin ? stagingInstallerLocations.get(url.pathname) : undefined;
    if (location) return new Response(null, {
      status: 302, headers: { Location: location, 'Cache-Control': 'no-store' },
    });
  }
  const scoped={...env,__aglitReportLogin:licensed?undefined:(email:string)=>reportLogin(env,email),__aglitLoginReporting:{enabled:!licensed,localRetentionDays:licensed?0:90,remoteCollector:!licensed&&typeof env.AGLIT_LOGIN_REPORT_ENDPOINT==='string'}};
  return worker.fetch(request,scoped as never,ctx as never);
 }
};
