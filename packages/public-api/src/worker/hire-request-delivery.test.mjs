import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const source=fs.readFileSync(new URL('./public-api-worker.ts',import.meta.url),'utf8');
const block=source.slice(source.indexOf('type DemoRequestRecord ='),source.indexOf('// Apple Sign In callback handler'));
function fixture({configured=true,fail=false,requestType='hire_employee'}={}){
 let sends=0,stored;
 const load=new Function('EMAIL_PATTERN','DEMO_REQUEST_NOTIFICATION_FROM','DEMO_REQUEST_NOTIFICATION_RECIPIENT','getGmailSendFromEmail','sendGmailRawMessage','console',stripTypeScriptTypes(block)+';return handleDemoRequest;');
 const handle=load(/^[^\s@]+@[^\s@]+\.[^\s@]+$/,'requests@aglit.ai','allen@aglit.ai',()=> 'requests@aglit.ai',async(_env,mime)=>{sends++;assert.match(mime,/To: allen@aglit.ai/);assert.match(mime,/Hire employee request/);if(fail)throw Error('delivery failed');},{warn(){},error(){}});
 const c={env:{ENVIRONMENT:'test',...(configured?{GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL:'requests@aglit.ai',GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON:'test-only'}:{}),DEMO_REQUESTS:{get:async()=>null,put:async(_key,value)=>{stored=JSON.parse(value);}}},
 req:{json:async()=>({email:'person@example.com',requestType,computerCount:1,workflowDescription:'Provision a new cloud device.'}),header:()=> 'https://console.aglit.ai'},json:(body,status)=>({body,status})};
 return{run:()=>handle(c),get sends(){return sends;},get stored(){return stored;}};
}
test('cloud hire succeeds only after the existing Gmail transport completes',async()=>{
 const f=fixture();const result=await f.run();assert.equal(result.status,201);assert.equal(f.sends,1);assert.equal(f.stored.requestType,'hire_employee');
});
test('failed cloud email returns 503 rather than a sent acknowledgement',async()=>{
 const f=fixture({fail:true});assert.equal((await f.run()).status,503);assert.equal(f.sends,1);
});
test('unconfigured cloud email returns 503 without calling transport',async()=>{
 const f=fixture({configured:false});assert.equal((await f.run()).status,503);assert.equal(f.sends,0);
});
test('existing whitelist submission remains available without email configuration',async()=>{
 const f=fixture({configured:false,requestType:'whitelist'});assert.equal((await f.run()).status,201);assert.equal(f.sends,0);
});
