import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import path from 'node:path';
import { networkInterfaces } from 'node:os';

export type PeerAddress = { address: string; port: number };
export type PeerRoute = { relayTicket?: string; certificate: string; endpoints: PeerAddress[]; publicKey: string };

export function streamKey() {
  const {privateKey} = generateKeyPairSync('x25519');
  const {x,d} = privateKey.export({format:'jwk'});
  return {publicKey:Buffer.from(x!, 'base64url').toString('hex'), secret:Buffer.from(d!, 'base64url').toString('hex')};
}

export function directAddresses() {
  return Object.entries(networkInterfaces()).flatMap(([name, interfaces]) => {
    if (/^(utun|tun|tap|tailscale|wg|zt|ipsec|ppp|lo\d|vpn)/i.test(name)) return [];
    return (interfaces ?? []).filter(i => !i.internal &&
      (/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(i.address) ||
       (i.family === 'IPv6' && /^[23][a-f0-9]{3}:/i.test(i.address) && !i.scopeid)))
      .map(i => i.address);
  }).sort((a,b) => Number(a.includes(':')) - Number(b.includes(':'))).slice(0,4);
}

// Each helper owns one isolated WireGuard stack. The parent's pipe and the
// authenticated stream lifetime bound the child. Keys never appear in argv.
export function startWireGuard(config: {peerKey:string; localPort:number} | {secret:string; offer:PeerRoute}) {
  const devRoot = process.env.NODE_ENV === 'development' && process.env.AGLIT_DEV_SOURCE_ROOT;
  const file = process.platform === 'win32' ? 'aglit-wireguard.exe' : 'aglit-wireguard';
  const binary = devRoot ? path.join(devRoot,'packages/desktop-app/.build/wireguard',process.arch,file)
    : path.join(process.resourcesPath,'wireguard',file);
  return new Promise<{port:number; publicKey:string; close:()=>void}>((resolve,reject) => {
    const child = spawn(binary,[],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    const close = () => { if (child.exitCode === null && !child.killed) child.kill(); };
    const role = 'localPort' in config ? 'listener' : 'dialer';
    const fail = (reason: string) => {
      clearTimeout(timer);
      close();
      reject(Error(`Direct WireGuard connection unavailable (${role}: ${reason}).`));
    };
    const timer = setTimeout(() => fail('startup timed out'),13000);
    child.once('error',(error: NodeJS.ErrnoException) => fail('launch ' + (error.code ?? 'failed')));
    child.once('exit',(code,signal) => fail('early exit ' + (signal ?? code)));
    child.stdin.on('error',() => fail('input closed'));
    child.stdout.on('error',() => fail('output closed'));
    let response = '';
    child.stdout.on('data', chunk => {
      response += chunk;
      if (response.length>256) return fail('invalid response');
      if (!response.endsWith('\n')) return;
      try {
        const {port,publicKey} = JSON.parse(response);
        if (!Number.isInteger(port) || port<1024 || port>65535 ||
            ('localPort' in config && !/^[a-f0-9]{64}$/.test(publicKey))) return fail('invalid response');
        clearTimeout(timer);
        resolve({port,publicKey,close});
      } catch { fail('invalid response'); }
    });
    child.stdin.write(JSON.stringify(config)+'\n');
  });
}
