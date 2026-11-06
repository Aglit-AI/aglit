#!/usr/bin/env node
// Local demonstration issuer only. Never expose this fixed demo identity to a
// public network or use it as an enterprise identity service.
import http from 'node:http';
import {createHash,randomBytes} from 'node:crypto';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';
const issuer=process.env.AGLIT_SAMPLE_OIDC_ORIGIN||'http://127.0.0.1:59091',client='aglit-self-host-sample';
const appOrigin=process.env.AGLIT_SAMPLE_APP_ORIGIN||'http://127.0.0.1:59090';
const tokenLifetime=Number(process.env.AGLIT_SAMPLE_TOKEN_TTL_SECONDS||300);
if(!Number.isSafeInteger(tokenLifetime)||tokenLifetime<300||tokenLifetime>3600)throw Error('Demo token lifetime must be 300–3600 seconds');
for(const [origin,port]of [[issuer,'59091'],[appOrigin,'59090']]){
 const value=new URL(origin);
 if(value.origin!==origin||value.protocol!=='http:'||!['localhost','127.0.0.1'].includes(value.hostname)||value.port!==port)throw Error('Demo issuer and application must use explicit loopback origins');
}
const redirect=appOrigin+'/auth/providers/work/callback';
const subject=process.env.AGLIT_SAMPLE_OIDC_SUBJECT||'local-demo-subject';
if(!/^[a-zA-Z0-9_-]{1,64}$/.test(subject))throw Error('Invalid local demo subject');
const {privateKey,publicKey}=await generateKeyPair('RS256');
const publicJwk=await exportJWK(publicKey);
const jwk={...publicJwk,kid:'local-demo-'+createHash('sha256').update(JSON.stringify(publicJwk)).digest('hex').slice(0,16),alg:'RS256',use:'sig'};
const consent=new Map(),codes=new Map();
const id=()=>randomBytes(32).toString('base64url');
const send=(res,status,value,headers={})=>{res.writeHead(status,{'Cache-Control':'no-store','Content-Type':'application/json',...headers});res.end(typeof value==='string'?value:JSON.stringify(value));};
const server=http.createServer(async(req,res)=>{
 try{
  if(req.headers.host!==new URL(issuer).host)return send(res,400,{error:'invalid_host'});
  const url=new URL(req.url,issuer);
  for(const store of [consent,codes])for(const [key,value]of store)if(value.expires<Date.now())store.delete(key);
  if(consent.size+codes.size>500)return send(res,429,{error:'demo_capacity'});
  if(req.method==='GET'&&url.pathname==='/.well-known/openid-configuration')return send(res,200,{issuer,authorization_endpoint:issuer+'/authorize',token_endpoint:issuer+'/token',jwks_uri:issuer+'/jwks',response_types_supported:['code'],subject_types_supported:['public'],id_token_signing_alg_values_supported:['RS256'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none']});
  if(req.method==='GET'&&url.pathname==='/jwks')return send(res,200,{keys:[jwk]});
  if(req.method==='GET'&&url.pathname==='/authorize'){
   const p=url.searchParams;
   if(p.get('client_id')!==client||p.get('redirect_uri')!==redirect||p.get('response_type')!=='code'||p.get('code_challenge_method')!=='S256'||!/^[-_A-Za-z0-9]{43}$/.test(p.get('code_challenge')||'')||!p.get('state')||!p.get('nonce'))return send(res,400,{error:'invalid_authorization_request'});
   const ticket=id();consent.set(ticket,{state:p.get('state'),nonce:p.get('nonce'),challenge:p.get('code_challenge'),expires:Date.now()+300000});
   // A no-referrer policy makes browser form POST Origin opaque (null). Keep
   // same-origin form provenance while withholding referrers from other origins.
   // Chromium also checks the form redirect against form-action: admit only this
   // installation alongside the issuer so the callback can complete.
   return send(res,200,`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Aglit local demo identity provider</title></head><body><h1>Local demo sign-in</h1><p>This issuer has one demo identity: aglit-demo@example.test. It is for local validation only.</p><form method="post" action="/consent"><input type="hidden" name="ticket" value="${ticket}"><button type="submit">Sign in as demo user</button></form></body></html>`,{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':`default-src 'none'; form-action 'self' ${appOrigin}; frame-ancestors 'none'; base-uri 'none'`,'Referrer-Policy':'same-origin'});
  }
  if(req.method==='POST'&&['/token','/consent'].includes(url.pathname)){
   let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>8192){req.destroy();return;}}
   const body=new URLSearchParams(raw);
   if(url.pathname==='/consent'){
    if(req.headers.origin!==issuer)return send(res,403,{error:'invalid_origin'});
    const request=consent.get(body.get('ticket'));consent.delete(body.get('ticket'));
    if(!request)return send(res,400,{error:'expired_consent'});
    const code=id();codes.set(code,request);const target=new URL(redirect);target.search=new URLSearchParams({code,state:request.state,iss:issuer}).toString();
    return send(res,303,'',{Location:target.href});
   }
   const code=body.get('code'),request=codes.get(code);codes.delete(code);
   if(!request||body.get('client_id')!==client||body.get('redirect_uri')!==redirect||body.get('grant_type')!=='authorization_code'||createHash('sha256').update(body.get('code_verifier')||'').digest('base64url')!==request.challenge)return send(res,400,{error:'invalid_grant'});
   const token=await new SignJWT({nonce:request.nonce,email:'aglit-demo@example.test',email_verified:true,given_name:'Aglit',family_name:'Demo'}).setProtectedHeader({alg:'RS256',kid:jwk.kid}).setIssuer(issuer).setAudience(client).setSubject(subject).setIssuedAt().setExpirationTime(Math.floor(Date.now()/1000)+tokenLifetime).sign(privateKey);
   return send(res,200,{id_token:token,token_type:'Bearer',expires_in:tokenLifetime});
  }
  return send(res,404,{error:'not_found'});
 }catch{return send(res,500,{error:'demo_unavailable'});}
});
server.listen(59091,'127.0.0.1',()=>console.log('Local demo OIDC issuer: '+issuer));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>process.exit(0)));
