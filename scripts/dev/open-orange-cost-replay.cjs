#!/usr/bin/env node
'use strict';

const {spawn} = require('node:child_process');
const {createHash, createHmac, randomBytes, randomUUID} = require('node:crypto');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {createInterface} = require('node:readline');
const {setTimeout: delay} = require('node:timers/promises');
const {parseArgs} = require('node:util');
const {openOrangeTools} = require('./open-orange-tools.cjs');
const {saveCostReport} = require('./cloudflare-cost-history.cjs');

const rates = {workerRequests:0.30, kvReads:0.50, kvWrites:5, kvDeletes:5, kvLists:5,
  r2ClassA:4.50, r2ClassB:0.36, durableObjectFetches:0.15};
const workload = [
  ['health','/health',200], ['providers','/auth/providers',200],
  ['signed-out-profile','/me',401], ['profile','/me',200,true],
  ['inventory','/api/users/me/devices',200,true],
];

async function main() {
  const {values} = parseArgs({options:{dist:{type:'string'},samples:{type:'string',default:'5'},
    'cpu-ms':{type:'string'},case:{type:'string',multiple:true},save:{type:'boolean'},help:{type:'boolean'}}});
  if (values.help) {
    console.log('Usage: open-orange-cost-replay.cjs --dist SERVER_DIST [--samples 5] [--case health|providers|signed-out-profile|profile|inventory] [--cpu-ms CALIBRATED_MEAN] [--save]');
    return;
  }
  const samples = Number(values.samples);
  if (!values.dist || !Number.isInteger(samples) || samples < 1 || samples > 100) throw Error('Supply --dist and 1–100 samples per case.');
  const cpuMs = values['cpu-ms'] === undefined ? null : Number(values['cpu-ms']);
  if (cpuMs !== null && (!values['cpu-ms'].trim() || !Number.isFinite(cpuMs) || cpuMs < 0)) throw Error('Supply a nonnegative calibrated CPU mean in milliseconds.');
  const selected = workload.filter(([name]) => !values.case || values.case.includes(name));
  if (values.case && values.case.length !== selected.length) throw Error('Unknown or duplicate case. See --help.');
  const {cli} = openOrangeTools();
  const dist = path.resolve(values.dist);
  const artifact = await fs.readFile(path.join(dist,'worker.js'));
  const manifestBytes = await fs.readFile(path.join(dist,'bindings.json'));
  const manifest = JSON.parse(manifestBytes);
  const directory = await fs.mkdtemp(path.join(tmpdir(),'aglit-cost-replay-'));
  const key = randomBytes(32).toString('hex'), secret = randomBytes(32).toString('hex');
  let child, closed;
  try {
    await fs.writeFile(path.join(directory,'artifact.mjs'), artifact);
    await fs.copyFile(path.join(__dirname,'open-orange-replay-worker.mjs'),path.join(directory,'worker.mjs'));
    const durable = Object.entries(manifest.durableObjects).map(([name,entry]) => ({name,class_name:entry.className}));
    const config = {name:'aglit-cost-replay',main:'worker.mjs',compatibility_date:manifest.compatibilityDate,
      compatibility_flags:manifest.compatibilityFlags,
      kv_namespaces:manifest.kv.map(binding => ({binding,id:binding})),
      r2_buckets:manifest.r2.map(binding => ({binding,bucket_name:binding.toLowerCase().replaceAll('_','-')})),
      ...(durable.length && {durable_objects:{bindings:durable},migrations:[{tag:'v1',new_sqlite_classes:durable.map(d => d.class_name)}]}),
      vars:{REPLAY_KEY:key,REPLAY_BINDINGS:manifest,ENVIRONMENT:'development',AGLIT_DEPLOYMENT_MODE:'self-hosted',
        AGLIT_APP_ORIGIN:'https://cost.example.invalid',DOMAIN_NAME:'cost.example.invalid',SESSION_HMAC_SECRET:secret,
        AGLIT_DEVICE_TRANSPORT:'private', AGLIT_DEVICE_TRANSPORT_PROVIDER:'tailscale',
        AGLIT_AUTH_BUILTIN_PROVIDERS:'google,apple',GOOGLE_LOGIN_CLIENT_ID:'replay.apps.googleusercontent.com',
        GOOGLE_LOGIN_CLIENT_SECRET:'disposable-replay',APPLE_CLIENT_ID:'invalid.example.replay',
        AGLIT_BILLING_PROVIDER:'disabled',AGLIT_DATADOG_LOGS_ENABLED:'0',AGLIT_DATADOG_METRICS_ENABLED:'0'}};
    await fs.writeFile(path.join(directory,'worker.json'),JSON.stringify(config),{mode:0o600});
    child = spawn(process.execPath,[cli,'dev','-c','worker.json','--ip','127.0.0.1','--port','0','--json'],{
      cwd:directory, env:{HOME:directory,PATH:process.env.PATH,DO_NOT_TRACK:'1'},stdio:['ignore','pipe','inherit']});
    closed = once(child,'close');
    const lines = createInterface({input:child.stdout});
    const ready = new Promise(resolve => lines.on('line',line => {
      try {
        const event = JSON.parse(line);
        if (event.type === 'ready' && /^http:\/\/127\.0\.0\.1:\d+$/.test(event.url)) resolve(event.url);
      } catch { /* Ignore other CLI output. */ }
    }));
    const url = await Promise.race([ready,closed.then(()=>null),delay(60000,null,{ref:false})]);
    if (!url) throw Error('OpenOrange replay did not become ready.');
    async function invoke(payload) {
      const response = await fetch(url,{method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},
        body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)});
      if (!response.ok) throw Error('Replay worker failed (HTTP '+response.status+').');
      return response.status === 204 ? null : response.json();
    }
    let session;
    if (selected.some(([, , ,authenticated]) => authenticated)) {
      const iat = new Date(), exp = new Date(+iat+3600000), sid = randomUUID(), id = randomUUID(), email = 'replay@example.invalid';
      const accountId = createHash('sha256').update('aglit-passkeys:'+email).digest('hex');
      await invoke({sid,expiresAt:+exp,accountId,seed:{id,userId:randomUUID(),email,firstName:'Replay',lastName:'Account',createdAt:iat,updatedAt:iat}});
      const claims = Buffer.from(JSON.stringify({sid,uid:id,email,iat,exp,csrf:randomUUID()})).toString('base64url');
      session = 's1.'+claims+'.'+createHmac('sha256',secret).update(claims).digest('base64url');
    }
    const cases = [];
    for (const [label,route,expected,authenticated] of selected) {
      const operations = {};
      for (let i=0;i<samples;i++) {
        const result = await invoke({path:route,session:authenticated ? session : undefined});
        if (result.status !== expected) throw Error(label+' returned '+result.status+' (expected '+expected+').');
        for (const [op,n] of Object.entries(result.counts)) {
          if (!Object.hasOwn(rates,op) || !Number.isSafeInteger(n) || n < 0) throw Error('Unexpected metering result.');
          operations[op] = (operations[op] ?? 0)+n;
        }
      }
      const perMillion = Object.entries(operations).reduce((sum,[op,n])=>sum+n*rates[op]/samples,(cpuMs ?? 0)*0.02);
      cases.push({label,samples,status:expected,operations,cloudflareEquivalentUsd:perMillion*samples/1e6,
        cloudflareEquivalentUsdPerMillionRequests:perMillion});
    }
    const digest = bytes => createHash('sha256').update(bytes).digest('hex');
    const report = {mode:'open-orange-artifact-replay',workerSha256:digest(artifact),bindingsSha256:digest(manifestBytes),
      ratesUsdPerMillion:{...rates,workerCpuMs:0.02},assumedCpuMsPerRequest:cpuMs,cases,coverage:'Marginal Cloudflare equivalent before allowances. Counts foreground API requests and observed API Worker KV, R2 and Durable Object fetch attempts. CPU is included only with an explicit calibrated mean. Excludes storage, duration, SQL, background work, downstream workers and actual hosting charges.'};
    if (values.save) console.error('Saved '+await saveCostReport(report));
    console.log(JSON.stringify(report,null,2));
  } finally {
    try { if (child && child.exitCode === null && !child.signalCode) child.kill(); if (closed) await closed; }
    finally { await fs.rm(directory,{recursive:true,force:true}); }
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
