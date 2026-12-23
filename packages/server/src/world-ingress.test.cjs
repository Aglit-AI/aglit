'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const {once} = require('node:events');
const {host, classify, forward} = require('./world-ingress.cjs');

test('pin authority and SNI together and reserve the name even without TLS setup', () => {
  const check = (servername, headers, url = '/') => classify({socket:{servername}, headers, url});
  const consoleHost = 'console.staging.aglit.ai';
  assert.equal(check(consoleHost, {host:consoleHost}), 'other');
  assert.equal(check(host, {':authority':host + ':443'}), 'world');
  assert.equal(check(host, {host, ':authority':consoleHost}), 'deny');
  assert.equal(check(consoleHost, {host}), 'deny');
  assert.equal(check(host, {host:consoleHost}), 'deny');
  assert.equal(check(host, {host}, '//bad'), 'deny');
  assert.equal(check(host, {host, 'content-length':'1'}), 'deny');
  let status;
  const req = {socket:{servername:host}, headers:{host}, url:'/'};
  assert.ok(forward(req, {writeHead(code) { status = code; return this; }, end() {}}));
  assert.equal(status, 421);
});

test('forward only game requests and preserve WebSocket bytes', {timeout:5000}, async t => {
  const target = 'brian.tailtest.ts.net';
  const listen = async server => {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(() => server.close());
    return server.address().port;
  };
  const guest = http.createServer((req,res) => {
    assert.equal(req.headers.host, host);
    for (const h of ['cookie','authorization','x-forwarded-for']) assert.equal(req.headers[h],undefined);
    res.writeHead(200, {'set-cookie':'bad=1','content-security-policy':"frame-ancestors 'self'"}).end('game');
  });
  guest.on('upgrade', (req,socket,head) => {
    assert.equal(req.headers.origin, 'https://' + host);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: test\r\n\r\n');
    socket.write(head);
    socket.pipe(socket);
  });
  const port = await listen(guest);
  t.mock.method(https, 'request', opts => {
    assert.equal(opts.hostname, target);
    assert.equal(opts.servername, target);
    assert.equal(opts.port, 8443);
    assert.notEqual(opts.rejectUnauthorized, false);
    return http.request({...opts,hostname:'127.0.0.1',port});
  });
  const route = (req,res,head) => {
    req.socket.servername = host;
    assert.ok(forward(req,res,target,head));
  };
  const edge = http.createServer(route);
  edge.on('upgrade',route);
  const url = 'http://127.0.0.1:' + await listen(edge);
  const get = (headers,path='/') => new Promise((resolve,reject) => {
    const req = http.get(url+path,{headers:{host,...headers}},resolve);
    req.on('upgrade', (_,socket,head) => resolve({socket,head}));
    req.on('error',reject);
  });
  const response = await get({cookie:'hidden',authorization:'hidden','x-forwarded-for':'hidden'});
  assert.equal(response.headers['set-cookie'],undefined);
  assert.equal(response.headers['content-security-policy'],"frame-ancestors 'self'");
  let body = '';
  for await (const chunk of response) body += chunk;
  assert.equal(body,'game');
  const ws = {connection:'Upgrade',upgrade:'websocket','sec-websocket-version':'13','sec-websocket-key':'test'};
  const refused = await get({...ws,origin:'https://staging.aglit.ai'},'/ws');
  assert.equal(refused.statusCode,403);
  refused.resume();
  const {socket} = await get({...ws,origin:'https://' + host},'/ws');
  socket.write('hello');
  assert.equal(String((await once(socket,'data'))[0]),'hello');
  socket.destroy();
});
