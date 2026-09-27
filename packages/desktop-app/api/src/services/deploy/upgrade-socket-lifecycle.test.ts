import { PassThrough } from 'stream';
import { protectUpgradeSocket } from './upgrade-socket-lifecycle';

it('contains a client reset while routing is still awaiting a generation', async () => {
  const socket = new PassThrough();
  const connection = protectUpgradeSocket(socket);
  await Promise.resolve();
  expect(() =>
    socket.emit(
      'error',
      Object.assign(new Error('read ECONNRESET'), {
        code: 'ECONNRESET',
      })
    )
  ).not.toThrow();
  expect(connection.closed).toBe(true);
  expect(socket.destroyed).toBe(true);
  const lateUpstream = { destroy: jest.fn() };
  connection.add(lateUpstream);
  expect(lateUpstream.destroy).toHaveBeenCalledTimes(1);
});

it('cancels the pending upstream request when the client closes before upgrade', () => {
  const socket = new PassThrough();
  const connection = protectUpgradeSocket(socket);
  const request = { destroy: jest.fn() };
  connection.add(request);
  socket.emit('close');
  socket.emit('error', new Error('late reset'));
  expect(request.destroy).toHaveBeenCalledTimes(1);
});

it('closes both upgraded peers after a transport failure without affecting other clients', () => {
  const socket = new PassThrough();
  const other = new PassThrough();
  const connection = protectUpgradeSocket(socket);
  const otherConnection = protectUpgradeSocket(other);
  const upstream = new PassThrough();
  upstream.on('error', connection.close);
  connection.add(upstream);
  upstream.emit('error', new Error('read ECONNRESET'));
  expect(socket.destroyed).toBe(true);
  expect(upstream.destroyed).toBe(true);
  expect(otherConnection.closed).toBe(false);
  other.destroy();
});
