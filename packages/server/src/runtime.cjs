#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {parseArgs}=require('node:util');
const {createRelay}=require('./relay-server.cjs');
const {createHttpFront,uiManifest}=require('./http-front.cjs');
const {checkOrangeEngine,startOrange}=require('./orange-server.cjs');
const {connectDevice}=require('./relay-connector.cjs');
const {parse}=require('dotenv');
const {deploymentPolicy,secureAuthUrl,validateDeploymentEnvironment}=require('../../public-api/src/auth/deployment.ts');
const {accountAuthProviders}=require('../../public-api/src/auth/provider-spi.ts');
const {readPrivate,privateDirectory,createPrivate}=require('./private-files.cjs');
const {verifyLicense}=require('./license.cjs');
const {providerSettings,bindProviderSecrets}=require('./provider-settings.cjs');
const {createApnsFetch,startApnsBridge}=require('../../public-api/src/server/apns-http2.cjs');
const {developmentTailscaleOrigin}=require('../../public-api/src/worker/remote-access/private-device-transport.ts');
async function main(){
 const {values,positionals}=parseArgs({allowPositionals:true,options:{config:{type:'string'},'state-dir':{type:'string'},'secrets-file':{type:'string'},license:{type:'string'},'probe-auth':{type:'boolean'},help:{type:'boolean'},'api-only':{type:'boolean'},'open-orange':{type:'boolean'}}});
 if(values.help){console.log('aglit-server connect --config PRIVATE-CONNECTOR-FILE\naglit-server <start|check> --config FILE --state-dir DIRECTORY [--open-orange] [--license FILE] [--secrets-file FILE]\nOptional enterprise license disables login reporting. Unix, Node24+. Listener is loopback-only. Start serves the full Console UI, API, streaming and WebSocket proxy. --api-only is for separately managed UI frontends.');return;}
 const command=positionals[0];
 if(process.platform==='win32')throw Error('unix_private_storage_required');
 if(command==='connect'){if(positionals.length!==1||!values.config||Object.keys(values).some(k=>k!=='config'))throw Error('server_arguments_required');await connectDevice(values.config);return;}
 if(positionals.length!==1||!['start','check'].includes(command)||!values.config||!values['state-dir'])throw Error('server_arguments_required');
 const source=JSON.parse(fs.readFileSync(path.resolve(values.config),'utf8'));
 if(!source||Object.keys(source).some(k=>!['publicOrigin','port','deviceTransport','deviceApiOrigin','allowLoopbackHttp','allowedLoginDomains','authProviders','clientOrigins','loginReporting','builtinAuth','billing','push','environment','tailscaleDomain','tailscaleOrigins'].includes(k))||!Number.isSafeInteger(source.port)||source.port<1024||source.port>65535||source.allowLoopbackHttp!==undefined&&typeof source.allowLoopbackHttp!=='boolean'||!Array.isArray(source.authProviders)||!Array.isArray(source.allowedLoginDomains)||source.allowedLoginDomains.some(d=>typeof d!=='string'))throw Error('invalid_server_config');
 source.publicOrigin=process.env.AGLIT_APP_ORIGIN??source.publicOrigin;
 if(source.deviceTransport!==undefined&&!['relay','public','tailscale'].includes(source.deviceTransport))throw Error('invalid_device_ingress');
 const legacyProvider=process.env.AGLIT_DEVICE_TRANSPORT_PROVIDER;
 const transport=source.deviceTransport??legacyProvider??'relay';
 const provider=['public','cloudflare'].includes(transport)?'custom':transport;
 if(!['relay','tailscale','custom'].includes(provider))throw Error('invalid_device_ingress');
 const relayEnabled=provider==='relay';
 const openOrange=values['open-orange']===true;
 if(openOrange){
  if(relayEnabled)throw Error('open_orange_requires_direct_device_transport');
  checkOrangeEngine();
 }
 if(provider==='custom'&&typeof source.deviceApiOrigin!=='string')throw Error('invalid_device_ingress');
 let origin;
 try{origin=secureAuthUrl(source.publicOrigin,source.allowLoopbackHttp===true);}catch{throw Error('invalid_server_origin');}
 if(origin.origin!==source.publicOrigin||origin.username||origin.password)throw Error('invalid_server_origin');
 const packageRoot=path.resolve(__dirname,'..');
 function sensitivePath(file){const full=path.resolve(file);if(full===packageRoot||full.startsWith(packageRoot+path.sep))throw Error('sensitive_path_in_package_or_checkout');let current=path.dirname(full);for(;;){if(fs.existsSync(path.join(current,'.git')))throw Error('sensitive_path_in_package_or_checkout');const next=path.dirname(current);if(next===current)break;current=next;}return full;}
 sensitivePath(values['state-dir']);if(values['secrets-file'])sensitivePath(values['secrets-file']);
 const license=values.license?verifyLicense(sensitivePath(values.license),source.publicOrigin):null;
 const vars={AGLIT_DEPLOYMENT_MODE:'self-hosted',AGLIT_BILLING_PROVIDER:'disabled',AGLIT_APP_ORIGIN:source.publicOrigin,AGLIT_AUTH_ALLOW_LOOPBACK_HTTP:source.allowLoopbackHttp?'1':'0',AGLIT_SELF_HOSTED_LOGIN_DOMAINS:source.allowedLoginDomains.join(','),AGLIT_AUTH_PROVIDERS:JSON.stringify(source.authProviders),DOMAIN_NAME:origin.hostname,ENVIRONMENT:origin.protocol==='https:'?'production':'development',AGLIT_DEVICE_TRANSPORT:'public',AGLIT_DATADOG_LOGS_ENABLED:'0',AGLIT_DATADOG_METRICS_ENABLED:'0'};
 const configured=providerSettings(source);Object.assign(vars,configured.vars);
 if(source.environment!==undefined){if(!['production','staging','development'].includes(source.environment))throw Error('invalid_server_config');vars.ENVIRONMENT=source.environment;}
 vars.AGLIT_DEVICE_TRANSPORT_PROVIDER=provider;
 const classification=JSON.parse(fs.readFileSync(path.join(__dirname,'build-classification.json'),'utf8'));
 if(classification.version!==1||typeof classification.qualificationOnly!=='boolean'||classification.qualificationOnly&&!['development','staging'].includes(vars.ENVIRONMENT))throw Error('invalid_server_config');
 if(provider==='tailscale'){
  vars.AGLIT_DEVICE_TRANSPORT='private';
  const routes=source.tailscaleOrigins;
  if(routes!==undefined){
   if(!['staging','development'].includes(vars.ENVIRONMENT)||!routes||typeof routes!=='object'||Array.isArray(routes)||Object.keys(routes).length>128)throw Error('invalid_device_ingress');
   vars.AGLIT_DEV_TAILSCALE_ORIGINS=routes;
   for(const id of Object.keys(routes)){if(!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(id)||!developmentTailscaleOrigin(vars,id))throw Error('invalid_device_ingress');}
  }
  const domains=new Set(Object.values(routes??{}).map(route=>new URL(route).hostname.split('.').slice(1).join('.')));
  const tailnet=source.tailscaleDomain??process.env.AGLIT_TAILSCALE_DOMAIN??(domains.size===1?[...domains][0]:undefined);
  if(tailnet!==undefined&&!/^[a-z0-9-]+\.ts\.net$/.test(tailnet)||tailnet===undefined&&!routes)throw Error('invalid_device_ingress');
  if(tailnet)vars.AGLIT_TAILSCALE_DOMAIN=tailnet;
  else delete vars.AGLIT_DEVICE_TRANSPORT_PROVIDER; // Legacy explicit routes without an automatic tailnet policy.
 }else if(source.tailscaleDomain!==undefined||(source.tailscaleOrigins!==undefined&&legacyProvider===undefined))throw Error('invalid_device_ingress');
 if(source.deviceApiOrigin!==undefined){if(typeof source.deviceApiOrigin!=='string'||!source.deviceApiOrigin.includes('{deviceId}'))throw Error('invalid_device_ingress');const u=new URL(source.deviceApiOrigin.replaceAll('{deviceId}','device'));if(u.username||u.password||u.search||u.hash||u.pathname!=='/'||(u.protocol!=='https:'&&!(source.allowLoopbackHttp&&u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname))))throw Error('invalid_device_ingress');vars.AGLIT_DEVICE_API_ORIGIN=source.deviceApiOrigin;}
 const reporting=source.loginReporting;
 if(reporting!==undefined){
  if(!reporting||typeof reporting!=='object'||Array.isArray(reporting)||Object.keys(reporting).sort().join(',')!=='endpoint,tokenEnv'||typeof reporting.endpoint!=='string'||typeof reporting.tokenEnv!=='string'||!/^AUTH_[A-Z][A-Z0-9_]*$/.test(reporting.tokenEnv))throw Error('invalid_login_reporting');
  const u=new URL(reporting.endpoint);
  if(u.username||u.password||u.search||u.hash||(u.protocol!=='https:'&&!(source.allowLoopbackHttp&&u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname))))throw Error('invalid_login_reporting');
  if(!license){vars.AGLIT_LOGIN_REPORT_ENDPOINT=reporting.endpoint;vars.AGLIT_LOGIN_REPORT_TOKEN_ENV=reporting.tokenEnv;}
 }
 if(source.clientOrigins!==undefined)vars.AGLIT_ACCOUNT_CLIENT_ORIGINS=JSON.stringify(source.clientOrigins);
 const policy=deploymentPolicy(vars);
 if(policy.oidc.some(p=>p.clientSecretEnv&&(!/^AUTH_[A-Z][A-Z0-9_]*$/.test(p.clientSecretEnv)||p.clientSecretEnv in vars||p.clientSecretEnv.startsWith('AGLIT_')||['SESSION_HMAC_SECRET','ENVIRONMENT','DOMAIN_NAME','PUBLIC_API_HTTP_CONFIG'].includes(p.clientSecretEnv))))throw Error('invalid_provider_secret_binding');
 const secrets=values['secrets-file']?parse(readPrivate(path.resolve(values['secrets-file']))):{};
 const allowed=new Set([...policy.oidc.map(p=>p.clientSecretEnv).filter(Boolean),...configured.secretNames]);if(reporting)allowed.add(reporting.tokenEnv);
 for(const [name,value]of Object.entries(secrets))if(!allowed.has(name)||!value.trim())throw Error('unexpected_or_empty_secret_binding');
 const builtinSecrets=bindProviderSecrets(configured,secrets);
 if(!license&&reporting&&!secrets[reporting.tokenEnv])throw Error('login_reporting_secret_required');
 const state=path.resolve(values['state-dir']);
 if(command==='check'){
  const missing=policy.oidc.filter(p=>p.clientSecretEnv&&!secrets[p.clientSecretEnv]);
  if(missing.length)throw Error('provider_secret_required');
  if(values['probe-auth']){for(const provider of accountAuthProviders(vars).describe()){if(provider.protocol!=='oidc')continue;try{await accountAuthProviders(vars).get(provider.id).authorizationUrl({redirectUri:source.publicOrigin+'/auth/providers/'+provider.id+'/callback',state:crypto.randomBytes(32).toString('base64url'),nonce:crypto.randomBytes(32).toString('base64url'),codeChallenge:crypto.randomBytes(32).toString('base64url')});}catch{throw Error('auth_discovery_probe_failed');}}console.log('Configured OIDC discovery endpoints verified; native login remains an acceptance check. No credentials transmitted.');}
  console.log('Configuration valid. No credentials displayed.');return;
 }
 // Validate before creating keys, storage or a listener. Ambient secrets are never bindings.
 if(policy.oidc.some(p=>p.clientSecretEnv&&!secrets[p.clientSecretEnv]))throw Error('provider_secret_required');
 const assets=values['api-only']?null:uiManifest(__dirname);
 privateDirectory(state);
 if (openOrange ? ['kv','r2','do'].some(name=>fs.existsSync(path.join(state,name)))
   : fs.existsSync(path.join(state,'open-orange'))) throw Error('server_runtime_requires_separate_state');
 const lock=path.join(state,'server.lock'),lockNonce=crypto.randomUUID();
 try{createPrivate(lock,JSON.stringify({pid:process.pid,nonce:lockNonce}));}catch{throw Error('state_in_use_or_recovery_required');}
 let mf,timer,relay,front,orange,apnsBridge;
 const shutdown=new AbortController();
 const requestStop=()=>shutdown.abort();
 const stopped=new Promise(resolve=>shutdown.signal.addEventListener('abort',resolve,{once:true}));
 process.once('SIGINT',requestStop);process.once('SIGTERM',requestStop);process.once('disconnect',requestStop);
 process.on('message',message=>{if(message&&Object.keys(message).join(',')==='kind'&&message.kind==='aglit-server-stop-v1')requestStop();});
 try{
  const file=path.join(state,'installation-keys.json');
  try{fs.lstatSync(file);}catch(e){if(e.code!=='ENOENT')throw e;const pair=crypto.generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{format:'der',type:'spki'},privateKeyEncoding:{format:'der',type:'pkcs8'}});createPrivate(file,JSON.stringify({SESSION_HMAC_SECRET:crypto.randomBytes(48).toString('base64url'),AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY:pair.privateKey.toString('base64'),AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY:pair.publicKey.toString('base64')}));}
  const keys=JSON.parse(readPrivate(file));
  if(Object.keys(keys).sort().join(',')!=='AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY,AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY,SESSION_HMAC_SECRET'||typeof keys.SESSION_HMAC_SECRET!=='string'||keys.SESSION_HMAC_SECRET.length<32)throw Error('installation_keys_invalid');
  try{const key=crypto.createPrivateKey({key:Buffer.from(keys.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY,'base64'),format:'der',type:'pkcs8'});if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails.modulusLength<2048||crypto.createPublicKey(key).export({format:'der',type:'spki'}).toString('base64')!==keys.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY)throw Error();}catch{throw Error('installation_keys_invalid');}
  if(validateDeploymentEnvironment({...vars,...secrets,...builtinSecrets,...keys}).length)throw Error('server_configuration_incomplete');
  const manifest=JSON.parse(fs.readFileSync(path.join(__dirname,'bindings.json'),'utf8'));
  const bindings={...vars,...secrets,...builtinSecrets,...keys,...(license?{AGLIT_ENTERPRISE_LICENSE:license.envelope}:{})};
  const notifications=Object.fromEntries(['AGLIT_APP_ORIGIN','DOMAIN_NAME','ENVIRONMENT','AGLIT_DEVICE_TRANSPORT','AGLIT_DEVICE_TRANSPORT_PROVIDER','AGLIT_TAILSCALE_DOMAIN','AGLIT_DEVICE_API_ORIGIN','AGLIT_DEV_TAILSCALE_ORIGINS','AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY'].filter(k=>bindings[k]!==undefined).map(k=>[k,bindings[k]]));
  const expiry=()=>{const remaining=license.expiresAt*1000-Date.now();if(remaining<=0)requestStop();else timer=setTimeout(expiry,Math.min(30000,remaining));};if(license)expiry();
  if(openOrange){
   if(source.push?.apns){
    apnsBridge=await startApnsBridge({sandbox:source.push.apns.sandbox,bundleId:source.push.apns.bundleId});
    bindings.AGLIT_DEV_APNS_URL=apnsBridge.url;
    bindings.AGLIT_DEV_APNS_TOKEN=apnsBridge.token;
   }
   orange=await startOrange({packageDirectory:__dirname,state,manifest,bindings,notifications,port:values['api-only']?source.port:0,signal:shutdown.signal});
   if(!values['api-only'])front=await createHttpFront({directory:__dirname,artifact:assets,origin:source.publicOrigin,port:source.port,upstreamPort:orange.port});
   console.log('Aglit enterprise server with OpenOrange listening on 127.0.0.1:'+source.port+'. Public origin: '+source.publicOrigin);
   const result=await Promise.race([stopped.then(()=>null),orange.closed.then(()=> 'exited')]);
   if(result==='exited')throw Error('open_orange_start_failed');
   return;
  }
  const {Miniflare,Log,LogLevel,Response:RelayResponse,WebSocketPair,fetch:relayFetch}=require('miniflare');
  relay=createRelay({Response:RelayResponse,WebSocketPair,fetch:relayFetch,getIdentity:async id=>{
    const kv=await mf.getKVNamespace('SCOPED_REMOTE_DEVICES');
    const row=await kv.get('workspace-device:global:device:'+encodeURIComponent(id),'json');
    return row&&row.deviceId===id&&row.enabled===true&&row.ownerUserId&&row.publicKeyFingerprint?row:null;
  }});
  const apnsFetch=source.push?.apns?createApnsFetch({sandbox:source.push.apns.sandbox,bundleId:source.push.apns.bundleId,Response:RelayResponse}):null;
  const workerOptions={modules:true,modulesRoot:__dirname,compatibilityDate:manifest.compatibilityDate,compatibilityFlags:manifest.compatibilityFlags};
  mf=new Miniflare({host:'127.0.0.1',port:values['api-only']?source.port:0,upstream:source.publicOrigin,cf:false,log:new Log(LogLevel.NONE),verbose:false,
   kvPersist:path.join(state,'kv'),r2Persist:path.join(state,'r2'),durableObjectsPersist:path.join(state,'do'),cachePersist:path.join(state,'cache'),
   workers:[{...workerOptions,name:'aglit-enterprise-server',scriptPath:path.join(__dirname,'worker.js'),bindings,kvNamespaces:manifest.kv,r2Buckets:manifest.r2,durableObjects:manifest.durableObjects,
    serviceBindings:{...(apnsFetch?{AGLIT_APNS_TRANSPORT:apnsFetch}:{}),...(relayEnabled?{AGLIT_REVERSE_RELAY:request=>relay.fetch(request)}:{}),NOTIFICATION_CAPABILITIES:'aglit-enterprise-notification'}},
    {...workerOptions,name:'aglit-enterprise-notification',scriptPath:path.join(__dirname,'notification-worker.js'),bindings:notifications,kvNamespaces:manifest.kv.filter(name=>['SUBDOMAIN_REGISTRY','SCOPED_REMOTE_DEVICES'].includes(name))}]});
  const address=await mf.ready;
  if(!values['api-only'])front=await createHttpFront({directory:__dirname,artifact:assets,origin:source.publicOrigin,port:source.port,upstreamPort:Number(new URL(address).port)});
  const notification=await mf.getWorker('aglit-enterprise-notification');
  if((await notification.fetch(source.publicOrigin+'/__server_service_probe')).status!==404)throw Error('server_configuration_incomplete');
  console.log('Aglit enterprise server listening on 127.0.0.1:'+source.port+'. Public origin: '+source.publicOrigin);
  await stopped;
 }finally{clearInterval(timer);relay?.close();try{await front?.stop();await orange?.stop();await mf?.dispose();}finally{await apnsBridge?.stop();const owner=JSON.parse(readPrivate(lock));if(owner.pid!==process.pid||owner.nonce!==lockNonce)throw Error('state_lock_owner_changed');fs.unlinkSync(lock);}}
}
main().then(()=>{if(process.connected)process.disconnect();}).catch(error=>{const allowed=new Set(['invalid_connector_config','invalid_connector_identity','invalid_login_reporting','login_reporting_secret_required','unix_private_storage_required','server_arguments_required','auth_discovery_probe_failed','sensitive_path_in_package_or_checkout','invalid_server_config','invalid_server_origin','valid_enterprise_license_required','invalid_device_ingress','unexpected_or_empty_secret_binding','provider_secret_required','invalid_provider_secret_binding','private_file_required','state_in_use_or_recovery_required','installation_keys_invalid','server_configuration_incomplete','server_ui_missing','server_ui_invalid','invalid_orange_engine','open_orange_requires_direct_device_transport','server_runtime_requires_separate_state','open_orange_executable_required','open_orange_start_failed']);console.error(allowed.has(error.message)?error.message:'server_start_failed');process.exitCode=1;if(process.connected)process.disconnect();});
