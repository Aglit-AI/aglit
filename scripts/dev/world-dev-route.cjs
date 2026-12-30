'use strict';
// Dev only. The existing direct TLS listener never accepts PROXY preambles.
const http = require('node:http');
const net = require('node:net');
const name = 'world.dev.aglit.ai';
const tail = new net.BlockList();
// RFC 6598 shared address space used by Tailscale IPv4 peers.
const [sharedNetwork, prefixLength] = '100.64.0.0/10'.split('/');
tail.addSubnet(sharedNetwork, Number(prefixLength));
tail.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

// Tailscale Serve v1 reports the loopback target port, not the public port.
function parsePeer(line, listenerPort = 58444) {
  const parts = line.split(' ');
  if (parts.length !== 6 || parts[0] !== 'PROXY') return;
  const [, type, src, dst, port, target] = parts;
  const family = type === 'TCP4' ? 4 : type === 'TCP6' ? 6 : 0;
  if (!family || !/^[1-9]\d{0,4}$/.test(port) || Number(port)>65535 || target !== String(listenerPort)) return;
  const valid = ip => !ip.includes('%') && net.isIP(ip) === family && tail.check(ip, family===4?'ipv4':'ipv6');
  if (valid(src) && valid(dst)) return src;
}
function ingress(server, port = 58444) {
  const peers = new Map();
  const listener = net.createServer(socket => {
    socket.on('error',()=>socket.destroy());
    if (socket.remoteAddress !== '127.0.0.1') return socket.destroy();
    let id, upstream;
    const timer = setTimeout(()=>socket.destroy(),5000);
    socket.once('close',()=>{clearTimeout(timer);peers.delete(id);upstream?.destroy();});
    let prefix = Buffer.alloc(0);
    function read(data) {
      prefix = Buffer.concat([prefix,data]);
      const end = prefix.indexOf('\r\n');
      if (end<0 && prefix.length<108) return;
      const ip = end>=0 && end<=106 && parsePeer(prefix.toString('latin1',0,end),port);
      if (!ip) return socket.destroy();
      clearTimeout(timer);
      socket.pause();
      socket.off('data',read);
      upstream=net.connect(server.address().port,'127.0.0.1',()=>{
        if(socket.destroyed)return upstream.destroy();
        id=upstream.localPort;
        peers.set(id,ip);
        if(prefix.length>end+2)upstream.write(prefix.subarray(end+2));
        prefix=null;
        socket.pipe(upstream).pipe(socket);
      });
      upstream.on('error',()=>socket.destroy());
      upstream.once('close',()=>{peers.delete(id);socket.destroy();});
    }
    socket.on('data',read);
  });
  listener.on('error',()=>console.error('World Dev ingress unavailable'));
  listener.maxConnections=1024;
  listener.listen(port,'127.0.0.1');
  server.once('close',()=>listener.close());
  return {listener, peer:s=>s.localPort===server.address()?.port && peers.get(s.remotePort)};
}

function route(req, out, head, ingressState, port=8795) {
  const h=req.headers, ws=head!==undefined;
  const authority=h[':authority'] || h.host;
  const world=v=>typeof v==='string' && [name,name+':443'].includes(v.toLowerCase());
  if(!world(authority) && !world(h.host) && req.socket.servername!==name) return false;
  function reject(code) {
    if(ws) out.end('HTTP/1.1 '+code+' Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    else if(out.headersSent) out.destroy();
    else out.writeHead(code).end();
    return true;
  }
  const peer=ingressState?.peer(req.socket);
  if(!peer || !world(authority) || (h.host&&!world(h.host)) || req.socket.servername!==name ||
    'tailscale-funnel-request' in h || (h.origin && h.origin!=='https://'+name)) return reject(403);
  const path=req.url.split('?')[0];
  if(!/^[\x21-\x7e]+$/.test(req.url) || !req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) return reject(400);
  if(ws) {
    if(!['/ws','/link/tab'].includes(path) || req.method!=='GET' || h.origin!=='https://'+name ||
      h.upgrade?.toLowerCase()!=='websocket' || head.length>8192) return reject(403);
  } else if(!['GET','HEAD'].includes(req.method) &&
    !(req.method==='POST' && ['/survey','/save/start','/save/recover','/save/recovery','/save/forget','/link/mcp'].includes(path)) &&
    !(req.method==='PUT' && path==='/save') &&
    !(req.method==='DELETE' && path==='/link/mcp')) return reject(405);
  const headers={host:name,'x-forwarded-proto':'https','x-forwarded-for':peer};
  for(const k of ['accept','content-type','content-length','origin','sec-fetch-site','if-none-match','range'])
    if(h[k]!==undefined)headers[k]=h[k];
  if(path==='/link/mcp')for(const k of ['authorization','mcp-session-id','mcp-protocol-version','mcp-name','mcp-method'])
    if(h[k]!==undefined)headers[k]=h[k];
  if(path==='/save'||path.startsWith('/save/')){
    const cookie=String(h.cookie||'').split(/;\s*/).find(s=>/^__Host-aglitica=[A-Za-z0-9_-]{43}$/.test(s));
    if(cookie)headers.cookie=cookie;
  }
  if(ws) {
    Object.assign(headers,{connection:'Upgrade',upgrade:'websocket'});
    for(const k of ['sec-websocket-key','sec-websocket-version','sec-websocket-protocol'])
      if(h[k]!==undefined)headers[k]=h[k];
  }
  const up=http.request({hostname:'127.0.0.1',port,method:req.method,path:req.url,headers,agent:false});
  up.on('error',()=>reject(502));
  up.setTimeout(60000,()=>up.destroy());
  out.once('close',()=>up.destroy());
  up.on('response',r=>{
    if(ws){r.destroy();return reject(502);}
    for(const key of ['connection','keep-alive','transfer-encoding','upgrade','proxy-connection'])delete r.headers[key];
    r.on('error',()=>out.destroy());
    out.writeHead(r.statusCode,r.headers);
    r.pipe(out);
  });
  up.on('upgrade',(r,s,first)=>{
    if(!ws||r.statusCode!==101||!r.headers['sec-websocket-accept']){s.destroy();return reject(502);}
    s.setTimeout(0);
    s.on('error',()=>out.destroy());
    out.on('error',()=>s.destroy());
    out.once('close',()=>s.destroy());
    s.once('close',()=>out.destroy());
    out.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: '+r.headers['sec-websocket-accept']+'\r\n\r\n');
    if(first.length)out.write(first);
    if(head.length)s.write(head);
    out.pipe(s).pipe(out);
  });
  if(ws)up.end();else req.pipe(up);
  return true;
}
module.exports={name,ingress,route,parsePeer};
