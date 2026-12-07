#!/usr/bin/env node
'use strict';

// Read-only discovery. Writes deployment configs; never changes live tunnels.
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('smol-toml');
const {readSetup}=require('./private-device-deployment.cjs');
const { resolveCloudflareDeployToken } = require('./cloudflare-deploy-auth.cjs');

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 2 || args[0] !== '--output' || args.slice(2).some(id => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(id))) {
    throw Error('Usage: node scripts/deploy/prepare-private-device-routing.cjs --output <Pipeline directory> <device-id> [...]');
  }
  const output = path.resolve(args[1]);
  const deviceIds = [...new Set(args.slice(2))];
  if (!deviceIds.length) throw Error('Select explicit enrolled device IDs; fleet-wide discovery is not implicit.');
  const root = path.resolve(__dirname, '../..');
  const packageRoot = path.join(root, 'packages/public-api');
  const base = parse(fs.readFileSync(path.join(packageRoot, 'wrangler.toml'), 'utf8'));
  const account = base.account_id;
  const token = resolveCloudflareDeployToken();
  async function read(resource) {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/${resource}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000),
    });
    const payload = await response.json();
    if (!response.ok || !payload.success) throw Error(`Cloudflare discovery rejected (${response.status}); no configuration changed.`);
    return payload.result;
  }
  let previous;try{previous=readSetup().value.workers['wrangler.toml'];}catch{ /* Fresh setup must resolve an existing tunnel ingress below. */ }
  const bindings = [], ports = {}, devices = [];
  for (const deviceId of deviceIds) {
    const tunnels = await read(`cfd_tunnel?is_deleted=false&name=${encodeURIComponent(deviceId + '-api')}`);
    const matches = tunnels.filter(t => t.name === deviceId + '-api');
    if (matches.length !== 1) throw Error(`Expected exactly one existing tunnel for ${deviceId}; preserve identity and investigate.`);
    const tunnel = matches[0];
    const {config} = await read(`cfd_tunnel/${tunnel.id}/configurations`);
    const hostname = new URL(base.vars.AGLIT_DEVICE_API_ORIGIN.replace('{deviceId}', deviceId)).hostname;
    const origins = (config?.ingress ?? []).filter(rule => rule.hostname === hostname && /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(rule.service ?? ''));
    const uniquePorts = [...new Set(origins.map(rule => Number(new URL(rule.service).port)))];
    // After ingress removal, use only a previously reviewed deployment binding
    // for this exact tunnel. Never guess a port or republish a discovery route.
    if (uniquePorts.length === 0 && previous?.bindings?.some(binding =>
      binding.binding === `DEVICE_VPC_${deviceId.toUpperCase().replace(/-/g, '_')}` &&
      binding.tunnel_id === tunnel.id)) {
      const port = previous.ports?.[deviceId];
      if (Number.isInteger(port)) uniquePorts.push(port);
    }
    if (uniquePorts.length !== 1 || uniquePorts[0] < 1 || uniquePorts[0] > 65535) {
      throw Error(`Cannot infer one loopback API port for ${deviceId}; no live change made.`);
    }
    ports[deviceId] = uniquePorts[0];
    bindings.push({binding: `DEVICE_VPC_${deviceId.toUpperCase().replace(/-/g, '_')}`, tunnel_id: tunnel.id});
    devices.push({deviceId, tunnelId: tunnel.id, port: ports[deviceId]});
  }
  fs.mkdirSync(output, {recursive: true, mode:0o700});
  const workers={};
  for (const file of ['wrangler.toml', 'wrangler-subdomain-proxy.toml', 'wrangler-notification.toml']) {
    const sites=(previous?.sites??[]).filter(site=>deviceIds.includes(site.deviceId));
    const hosts=new Set(sites.map(site=>`${site.name}.${site.deviceId}.sites.aglit.ai`));
    const routes=file==='wrangler.toml'?(previous?.routes??[]).filter(route=>hosts.has(route.pattern)):[];
    workers[file]={ports,bindings,sites:file==='wrangler-notification.toml'?[]:sites,routes,
      ...(file==='wrangler.toml'&&previous?.relayDeviceIds?{relayDeviceIds:previous.relayDeviceIds}:{}),
      ...(file==='wrangler.toml'&&previous?.relayByDefault!==undefined?{relayByDefault:previous.relayByDefault}:{})};
  }
  fs.writeFileSync(path.join(output,'routing.json'),JSON.stringify({version:1,workers},null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(`Prepared private routing for ${devices.length} selected devices. No deployment, DNS or tunnel mutation performed.`);
  console.log('Private mode is Worker-wide. Preserve existing tunnels and any configured shared relay policy.');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
