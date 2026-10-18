'use strict';
// Ordinary corporate email-code authentication at its existing public origin.
// This bridge never mints a session, accepts an email as authority, or returns
// reusable session/refresh material in the login JSON.
const operators=require('../../packages/pipeline-app/data/release-operators.json');
const authOrigin='https://console.aglit.ai';
function validate(body,verify){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).sort().join(',')!==(verify?'code,email':'email')||typeof body.email!=='string'||body.email.length>254)throw Error('Closed email login payload required');
 const email=body.email.trim().toLowerCase();if(!operators.includes(email))throw Error('Pipeline operator login required');
 if(verify&&(typeof body.code!=='string'||!/^\d{6}$/.test(body.code)))throw Error('A six-digit code is required');return verify?{email,code:body.code}:{email};
}
async function login(pathname,body){
 if(!['/auth/email/request-code','/auth/email/verify-code'].includes(pathname))throw Error('Canonical login route required');
 const verify=pathname.endsWith('/verify-code'),input=validate(body,verify);
 const response=await fetch(authOrigin+pathname,{method:'POST',headers:{'Content-Type':'application/json',Origin:authOrigin},body:JSON.stringify(input),redirect:'error',signal:AbortSignal.timeout(20000)});
 const text=await response.text();if(text.length>65536)throw Error('Login response exceeds bound');
 const result=JSON.parse(text);
 if(!response.ok)return{status:response.status,cookies:[],body:{error:'Email login request denied',reason:response.status===429?'rate-limited':'code-or-account-rejected'}};
 if(!verify)return{status:response.status,cookies:[],body:{requested:true}};
 if(result.user?.email?.trim().toLowerCase()!==input.email)throw Error('Authenticated login account differs');
 const cookies=response.headers.getSetCookie().filter(cookie=>/^(?:aglit_session_id|aglit_csrf_token)=/.test(cookie));
 if(!cookies.some(cookie=>cookie.startsWith('aglit_session_id=')&&/;\s*HttpOnly(?:;|$)/i.test(cookie))||!cookies.some(cookie=>cookie.startsWith('aglit_csrf_token=')))throw Error('Canonical browser session cookies unavailable');
 return{status:response.status,cookies:cookies.map(cookie=>cookie.replace(/;\s*Domain=[^;]+/gi,'')),body:{authenticated:true}};
}
function shell(nonce){return '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pipeline sign in</title><style nonce="'+nonce+'">body{font:16px system-ui;max-width:440px;margin:60px auto;padding:24px;line-height:1.5}input,button{font:inherit;padding:12px;margin:8px 0;width:100%;box-sizing:border-box}#status{white-space:pre-wrap}</style></head><body><h1>Sign in to Pipeline</h1><p>Use your authorized corporate email and its normal Aglit sign-in code.</p><form id="login"><label>Email<input id="email" type="email" autocomplete="email" required></label><button id="request" type="button">Send sign-in code</button><label>Code<input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label><button id="verify" type="submit">Sign in</button></form><p id="status" role="status"></p><script nonce="'+nonce+'">('+browser.toString()+')()</script></body></html>';}
function browser(){
 const status=document.getElementById('status'),email=document.getElementById('email'),code=document.getElementById('code'),request=document.getElementById('request'),verify=document.getElementById('verify');
 async function submit(path,body){request.disabled=true;verify.disabled=true;try{status.textContent='';const response=await fetch(path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),result=await response.json();if(!response.ok)throw Error(result.reason==='rate-limited'?'Please wait before requesting another code.':'Sign-in was not accepted. Check the account and code.');return result;}finally{request.disabled=false;verify.disabled=false;}}
 request.onclick=()=>submit('/auth/email/request-code',{email:email.value}).then(()=>{status.textContent='Code requested. Check this account’s latest Aglit sign-in email.';code.focus();}).catch(e=>status.textContent=e.message);
 document.getElementById('login').onsubmit=e=>{e.preventDefault();submit('/auth/email/verify-code',{email:email.value,code:code.value}).then(result=>{code.value='';if(result.authenticated===true)location.assign('/pipeline');}).catch(e=>status.textContent=e.message);};
}
module.exports={login,shell,validate,authOrigin};
