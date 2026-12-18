import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPUTER_USE_CONTROL_PATH, executeComputerUseControl, registerMiniComputerNativeControl,
  hasMacGuestProjectControl } from '../sdk/computer-use-control';
import { SshTunnelService } from './ssh-tunnel-service';

const project_id = '11111111-1111-4111-8111-111111111111';
const device_id = '22222222-2222-4222-8222-222222222222';
const call = (action: string, fields = {}) => executeComputerUseControl({
  method: 'POST', path: COMPUTER_USE_CONTROL_PATH, body: {action, ...fields},
});

test('Mac guest accepts the project worker protocol without exposing general SSH', {skip: process.platform !== 'darwin'}, async t => {
  const previous = process.env.AGLIT_LOCAL_GUEST;
  process.env.AGLIT_LOCAL_GUEST = '1';
  process.argv.push('--aglit-mini-computer-cli');
  t.after(() => {
    process.argv.pop();
    if (previous === undefined) delete process.env.AGLIT_LOCAL_GUEST;
    else process.env.AGLIT_LOCAL_GUEST = previous;
  });
  assert.equal(hasMacGuestProjectControl(), false);
  registerMiniComputerNativeControl(async input => input.action);
  assert.equal(hasMacGuestProjectControl(), true);
  assert.equal(await call('projects-mount-source', {project_id}), 'projects-mount-source');
  assert.equal(await call('ssh-connect', {device_id, purpose:'smb3', project_id}), 'ssh-connect');
  assert.equal(await call('ssh-exchange', {tunnel_id:project_id, sequence:'0', data:'', eof:'false'}), 'ssh-exchange');
  assert.equal(await call('ssh-close', {tunnel_id:project_id}), 'ssh-close');
  await assert.rejects(call('ssh-connect', {device_id}), /not available/);
  await assert.rejects(call('ssh-connect', {device_id, purpose:'smb3'}), /not available/);
  await assert.rejects(call('ssh-connect', {device_id, project_id}), /valid challenge/);
  await assert.rejects(call('projects-mount-source', {project_id:'invalid'}), /registered project/);
  await assert.rejects(call('ssh-status'), /not available/);
  const service = Object.create(SshTunnelService.prototype) as SshTunnelService;
  await assert.rejects(service.assertIncoming('owner@example.com', 'test'), /personal Computer Use/);
  await assert.rejects(service.connect({device_id}), /personal Computer Use/);
  await assert.rejects(service.connect({device_id, purpose:'smb3'}), /personal Computer Use/);
});

test('signed project-only requests cannot create a shell or arbitrary port forward', async () => {
  const service = Object.create(SshTunnelService.prototype) as SshTunnelService;
  service.assertIncoming = async () => 'session';
  for (const input of [{}, {purpose:'smb3'}, {project_id}, {project_id, purpose:'smb3', phone_proof:'unexpected'}]) {
    await assert.rejects(service.remote('open', 'member@example.com', 'test', input, 'peer', true),
      /Authenticated project stream required/);
  }
});
