// Native Cua adapter only: model selection and tax conclusions remain external.
import fs from 'node:fs/promises';
export const SELECTOR='input:not([type="hidden"]),select,textarea,button,[role="button"],a,[ng-click],[data-ng-click],[onclick]';
const compact=s=>String(s??'').replace(/\s+/g,' ').trim();
const deny=/captcha|turnstile|recaptcha|hcaptcha|sign.?in|log.?in|payment|pay now|file return|attest|affirm|certify|accept.*terms|agree/i;
function hostAllowed(url,request){const h=new URL(request.portal_url).hostname.replace(/^www\./,'');const u=new URL(url);return ['http:','https:'].includes(u.protocol)&&[h,'www.'+h].includes(u.hostname);}
function guard(url,request){if(!hostAllowed(url,request))throw Error('Navigation outside original portal host');}
async function facts(tab){
 return await tab.playwright.evaluate(({selector})=>{
  const visible=e=>{const css=getComputedStyle(e),box=e.getBoundingClientRect();
   if(css.visibility==='hidden'||css.display==='none'||!box.width||!box.height||box.right<=0||box.left>=innerWidth||box.bottom<=0)return false;
   for(let p=e;p;p=p.parentElement)if(getComputedStyle(p).opacity==='0')return false;
   return true;};
  const controls=[];
  for(const [domIndex,e] of [...document.querySelectorAll(selector)].entries()){
   if(!visible(e)||e.type==='password')continue;
   if(controls.length===70)break;
   controls.push({i:controls.length,domIndex,tag:e.tagName,type:e.type||'',id:e.id||'',name:e.name||'',
    text:(e.tagName==='INPUT'&&['submit','button','reset'].includes(e.type)?e.value:e.innerText||e.textContent||'').replace(/\s+/g,' ').trim().slice(0,600),
    label:e.labels?.length?[...e.labels].map(l=>l.innerText).join(' '):e.getAttribute('aria-label')||e.placeholder||'',
    group_text:e.type==='radio'?(e.closest('[role="group"],fieldset')?.innerText||'').replace(/\s+/g,' ').trim().slice(0,600):'',
    checked:e.type==='radio'?e.checked:undefined,
    disabled:!!e.disabled||e.getAttribute('aria-disabled')==='true',href:e.tagName==='A'?e.href:'',
    value:['INPUT','SELECT','TEXTAREA'].includes(e.tagName)?e.value:undefined,
    options:e.tagName==='SELECT'?[...e.options].map(o=>({v:o.value,t:o.text,disabled:o.disabled})):undefined,
    formId:e.form?.id||'',formAction:e.form?.action||'',formTarget:e.form?.target||'',target:e.target||''});
  }
  const chunks=[],stack=[document.body];let visited=0,length=0;
  while(stack.length&&visited++<10000&&length<8500){
   const node=stack.pop();
   if(typeof node==='string'){chunks.push(node);continue;}
   if(node.nodeType===3){chunks.push(node.textContent);length+=node.textContent.length;continue;}
   if(node.nodeType!==1||['SCRIPT','STYLE','NOSCRIPT'].includes(node.tagName)||!visible(node))continue;
   const block=['DIV','P','LI','H1','H2','H3','H4','BR','TR'].includes(node.tagName);
   if(block){chunks.push('\n');stack.push('\n');}
   for(const child of [...node.childNodes].reverse())stack.push(child);
  }
  const text=chunks.join('').replace(/[ \t]+/g,' ').replace(/\n\s*\n/g,'\n').trim().slice(0,8500);
  return {url:location.href,text,controls};
 },{selector:SELECTOR});
}
function identity(c){return JSON.stringify([c.domIndex,c.tag,c.type,c.id,c.name,c.label,c.text,c.href,c.formId,c.formAction,c.target,c.group_text||'']);}
function history(state,command,feedback){state.history??=[];state.history.push({command,feedback});return feedback;}
async function inspect(tab,request,state={}){
 guard(await tab.url(),request);
 const observation=await facts(tab);guard(observation.url,request);
 if(state.entered){const c=observation.controls.find(c=>identity(c)===state.entered.identity);
  if(state.entered.normalization?.operation==='digits_only'){
   state.entered.typed_value??=state.entered.expected;
   if(c&&/^[0-9 -]+$/.test(c.value)&&c.value.replace(/[^0-9]/g,'')===state.entered.typed_value){
    if(state.entered.expected!==c.value){state.history??=[];state.history.push({feedback:'Portal formatted the typed digits as '+JSON.stringify(c.value)+'; the exact digit sequence is unchanged.'});}
    state.entered.expected=c.value;state.entered.value=c.value;state.entered.portal_formatting_preserved_digits=true;
   }
  }
  const expected=state.entered.expected??request.original_id;state.acceptedObserved=!!c&&c.value===expected&&state.entered.value===expected;
 }
 const progress={original_id:request.original_id,typed_value:state.entered?.typed_value??null,
  normalization:state.entered?.normalization??null,
  portal_formatting_preserved_digits:state.entered?.portal_formatting_preserved_digits===true,
  entered_value:state.entered?.value??null,accepted_value_observed:state.acceptedObserved===true,
  lookup_submitted:!!state.submitted,submitted_value:state.submitted?.accepted_value??null};
 return {request,observation,progress,history:[...(state.history||[])]};
}
export async function observe(tab,request,prefix,state={}){
 const snapshot=await inspect(tab,request,state);
 const screenshot=typeof tab.getScreenshot==='function'?await tab.getScreenshot({emit:false}):await tab.screenshot({fullPage:false});
 // Parent supplies documented screenshot bytes; unsupported shapes fail closed.
 const bytes=screenshot instanceof Uint8Array?screenshot:screenshot?.data;
 if(!(bytes instanceof Uint8Array))throw Error('Expected native screenshot byte payload');
 const extension=bytes[0]===137&&bytes[1]===80?'png':bytes[0]===255&&bytes[1]===216?'jpg':null;
 if(!extension)throw Error('Expected PNG or JPEG screenshot');
 const screenshot_path=prefix+'.'+extension;
 await fs.writeFile(screenshot_path,bytes,{flag:'wx',mode:0o600});
 Object.assign(snapshot,{screenshot_path,captured_at_utc:new Date().toISOString()});
 await fs.writeFile(prefix+'.json',JSON.stringify(snapshot,null,2),{flag:'wx',mode:0o600});
 return snapshot;
}
export async function execute(tab,snapshot,command,state={}){
 const schemas={o:[['a'],['a']],c:[['a','i'],['a','i','v']],f:[['a','i','v'],['a','i','v','blur','normalization']],s:[['a','i','v'],['a','i','v']],r:[['a','outcome','observation','classification'],['a','outcome','observation','classification']]};
 if(!command||Array.isArray(command)||typeof command!=='object'||!schemas[command.a])throw Error('Invalid command object/action');
 const [required,allowed]=schemas[command.a];
 if(required.some(k=>!Object.hasOwn(command,k))||Object.keys(command).some(k=>!allowed.includes(k)))throw Error('Missing or unknown command fields');
 const request=snapshot.request;guard(await tab.url(),request);
 if(command.a==='o')return history(state,command,'Observed again; request a fresh snapshot.');
 if(command.a==='r'){
  if(!['observed','blocked'].includes(command.outcome)||['observation','classification'].some(k=>typeof command[k]!=='string'||!command[k].trim()||command[k].length>1500))throw Error('Invalid observation record');
  const current=await facts(tab);guard(current.url,request);
  if(command.outcome==='observed'&&(!state.submitted||compact(current.text)===state.submitted.beforeText))throw Error('No changed public lookup result: the identifier may be entered, but no completed lookup submission is available.');
  const verbatim_quote_matched=compact(current.text).includes(compact(command.observation));
  if(command.outcome==='blocked'&&!state.entered&&/cloudflare|turnstile|disabled/i.test(command.observation)&&current.controls.some(c=>c.tag==='INPUT'&&['text','search','tel',''].includes(c.type)&&!c.disabled))throw Error('Accessible identifier field remains; provider label alone is not blocking');
  return {status:'awaiting_independent_proof_review',verbatim_quote_matched,record:command,
   feedback:history(state,command,verbatim_quote_matched?'Verbatim observation queued for independent review; no validity claim accepted.':'Summary or screenshot claim queued for independent review; it is not a verified verbatim quote and no validity claim is accepted.')};
 }
 if(!Number.isInteger(command.i)||command.i<0||command.i>=snapshot.observation.controls.length)throw Error('Invalid current control index');
 if('v'in command&&typeof command.v!=='string')throw Error('Expected text value');
 const old=snapshot.observation.controls[command.i],current=await facts(tab);guard(current.url,request);
 const target=current.controls[command.i];
 if(!target||old.i!==command.i||identity(old)!==identity(target)||current.url!==snapshot.observation.url)throw Error('Stale target; inspect again');
 if(command.a==='f'&&target.tag==='SELECT'){
  if('normalization'in command||'blur'in command&&command.blur!==true||!target.options?.some(o=>o.v===command.v&&!o.disabled))throw Error('Dropdown setter requires an exact enabled option');
  command={a:'s',i:command.i,v:command.v};
 }
 if(target.disabled)throw Error('Disabled control; no input sent');
 const credentialField=['INPUT','TEXTAREA'].includes(target.tag)&&/user.?name|e.?mail|password/i.test([target.label,target.name,target.id].join(' '));
 const ordinaryRadio=target.type==='radio'&&target.group_text&&!deny.test(target.group_text)&&!deny.test(current.text);
 if(credentialField||deny.test([target.text,target.label,target.formId,target.formAction].join(' '))||['password','email','checkbox'].includes(target.type)||target.type==='radio'&&!ordinaryRadio)throw Error('Challenge/login/financial/attestation action prohibited');
 if(target.target&&target.target!=='_self'||target.formTarget&&target.formTarget!=='_self')throw Error('New browsing context unsupported');
 for(const url of [target.href,target.formAction].filter(Boolean))if(!/^javascript:(?:;|void\(0\);?)$/i.test(url))guard(url,request);
 const locator=(await tab.playwright.locator(SELECTOR).all())[target.domIndex];
 if(!locator||!await locator.evaluate(e=>!e.disabled&&e.getAttribute('aria-disabled')!=='true'))throw Error('Control became disabled');
 if(command.a==='c'&&ordinaryRadio){
  await locator.press('Space');const after=await facts(tab);guard(after.url,request);
  if(!after.controls.some(c=>identity(c)===identity(target)&&c.checked===true))throw Error('Radio selection was not observed');
  state.acceptedObserved=false;state.submitted=null;
  return history(state,command,'Selected observed radio option with keyboard; checked state verified.');
 }
 if(command.a==='f'){
  let expected=request.original_id;
  if(!('normalization'in command)&&command.v!==expected){const rule=current.text.match(/(?:Note:\s*)?(?:digits? only|numbers? only|do not use letters or dashes)[^\n.!]*[.!]?/i);
   if(rule&&command.v===expected.replace(/[^0-9]/g,''))command={...command,normalization:{operation:'digits_only',basis:rule[0].trim()}};
  }
  if('normalization'in command){const n=command.normalization;
   if(!n||typeof n!=='object'||Array.isArray(n)||Object.keys(n).sort().join(',')!=='basis,operation'||n.operation!=='digits_only'||typeof n.basis!=='string'||!compact(n.basis)||!compact(current.text).includes(compact(n.basis))||!/digits? only|numbers? only|do not use letters or dashes/i.test(n.basis))throw Error('Normalization requires an exact visible format instruction');
   expected=request.original_id.replace(/[^0-9]/g,'');
  }
  if(!expected||command.v!==expected||'blur'in command&&command.blur!==true||!(target.tag==='TEXTAREA'||target.tag==='INPUT'&&['text','search','tel','number',''].includes(target.type)))throw Error('Fill requires original or explicitly justified normalized ID');
  await locator.click();await locator.fill(command.v);await locator.press('Tab');
  const after=await facts(tab);guard(after.url,request);
  const accepted=after.controls.find(c=>identity(c)===identity(target));
  state.entered={identity:identity(target),value:accepted?.value,typed_value:command.v,expected,normalization:command.normalization??null};state.acceptedObserved=false;state.submitted=null;
  const outcome=!accepted?'Fill outcome uncertain: target no longer observed after blur':accepted.value===''?'Fill failed after blur: field is empty':accepted.value===expected?'Accepted input after blur':'Input changed after blur; inspect the actual value';
  return history(state,command,outcome+': '+JSON.stringify({typed_value:command.v,accepted_value:accepted?.value??null}));
 }
 if(command.a==='s'){
  if(target.tag!=='SELECT'||!target.options?.some(o=>o.v===command.v&&!o.disabled))throw Error('Option not currently selectable');
  await locator.selectOption(command.v);state.acceptedObserved=false;state.submitted=null;
  guard(await tab.url(),request);return history(state,command,'Selected observed option; inspect current state.');
 }
 if(command.v!==undefined&&compact(command.v)!==compact(target.text))throw Error('Expected click text differs');
 const submit=target.tag!=='A'&&(target.type==='submit'||/submit|verify|search|lookup|continue|next/i.test(target.text));
 const expected=state.entered?.expected??request.original_id;
 if(submit&&(!state.acceptedObserved||state.entered?.value!==expected||!current.controls.some(c=>identity(c)===state.entered.identity&&c.value===expected)))throw Error('Submission requires fresh observed exact accepted ID');
 // Clear uncertain state before dispatch; a thrown click must never invite duplicate submission.
 if(submit)state.acceptedObserved=false;
 try{await locator.click();}catch(error){history(state,command,'Click completion uncertain; inspect before another action.');throw error;}
 guard(await tab.url(),request);
 if(submit)state.submitted={accepted_value:expected,original_id:request.original_id,normalization:state.entered.normalization,beforeText:compact(current.text)};
 return history(state,command,'Clicked observed enabled control; inspect current state before reporting.');
}

/** Fixed browser-only adapter code; model text is passed later as validated JSON. */
export function aglitRuntimeSource(tabVariable,request){
 if(typeof tabVariable!=='string'||!/^[a-zA-Z_$][a-zA-Z0-9_$]{0,79}$/.test(tabVariable))throw Error('Invalid native tab variable');
 if(!request||Array.isArray(request)||Object.keys(request).sort().join(',')!=='original_id,portal_url,state'||
  ['state','original_id','portal_url'].some(k=>typeof request[k]!=='string'||!request[k].trim()||request[k].length>2048))throw Error('Invalid public lookup request');
 const url=new URL(request.portal_url);
 if(url.protocol!=='https:'||url.username||url.password)throw Error('HTTPS public portal required');
 const source=`var aglitTaxRuntime = (() => {
 const nativeTab=${tabVariable};
 const tab={playwright:nativeTab.playwright,url:()=>nativeTab.playwright.evaluate(()=>location.href)};
 const request=${JSON.stringify(request)},state={};let snapshot=null;
 const SELECTOR=${JSON.stringify(SELECTOR)},compact=${compact.toString()},deny=${deny.toString()};
 ${[hostAllowed,guard,facts,identity,history,inspect,execute].map(fn=>fn.toString()).join('\n')}
 return {
  inspect:async()=>{snapshot=await inspect(tab,request,state);return snapshot;},
  execute:async command=>{
   if(!snapshot)throw Error('Inspect before acting');
   try{return await execute(tab,snapshot,command,state);}
   catch(error){
    history(state,command,'Executor error: '+String(error.message).slice(0,600)+'. Inspect current state before retrying; do not assume completion.');
    throw error;
   }
  }
 };
})();`;
 if(source.length>32000)throw Error('Native adapter exceeds the registered code limit');
 return source;
}
