#!/usr/bin/env node
import { createHostVmCaptureAdapter } from './adapters.js';
import { readConfigFromEnv } from './config.js';
import { startHostVmCaptureServer } from './server.js';

const config = readConfigFromEnv();
const adapter = createHostVmCaptureAdapter(config);

const server = await startHostVmCaptureServer(config, adapter);

console.log(
  JSON.stringify({
    service: 'host-vm-capture-agent',
    bindHost: config.bindHost,
    port: config.port,
    adapter: adapter.kind,
    vmName: config.vmName,
    tokenRequired: Boolean(config.token),
  })
);

const shutdown = async () => {
  await server.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
