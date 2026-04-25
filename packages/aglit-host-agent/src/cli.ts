import { loadHostAgentConfigFromEnv } from './config';
import { createHostAgentServer } from './http/create-host-agent-server';
import { HostAgentService } from './services/host-agent-service';
import { InMemoryHypervisorAdapter } from './services/in-memory-hypervisor-adapter';
import { PodmanQemuHypervisorAdapter } from './services/podman-qemu-hypervisor-adapter';

const config = loadHostAgentConfigFromEnv();
const hypervisorAdapter =
  config.mode === 'podman-qemu'
    ? new PodmanQemuHypervisorAdapter(config)
    : new InMemoryHypervisorAdapter(config);
const service = new HostAgentService(hypervisorAdapter);
const server = createHostAgentServer(config, service);

server.listen(config.port, config.bindHost, () => {
  // eslint-disable-next-line no-console
  console.log(
    `[aglit-host-agent] listening on http://${config.bindHost}:${config.port} as ${config.hostId}`
  );
});
