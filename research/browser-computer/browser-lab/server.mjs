import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {createHash} from 'node:crypto';

// Technical evaluation only. Keep the image and guest binaries out of Git.
const packages = {
  'fltk-1.3.8-r0.apk':'1d6cde7824ea2ab599a27caaace2026203feb4a9fa0399b556c5c00655fe62c6',
  'dillo-3.0.5-r13.apk':'e251586808030c6d386614ad8f5a9b742392ecf4d97078edf9060e5ee5e0dec8',
};
const assets = new Map();
for (const [name,hash] of Object.entries(packages)) {
  const bytes = readFileSync(homedir()+'/.aglit-ai/development/browser-lab/'+name);
  if (createHash('sha256').update(bytes).digest('hex') !== hash) throw Error(name);
  assets.set('/'+name,bytes);
}
const midori = JSON.parse(readFileSync(new URL('midori.json',import.meta.url)));
if (process.argv.includes('--prepare')) {
  const {mkdirSync,writeFileSync} = await import('node:fs');
  const dir = homedir()+'/.aglit-ai/development/browser-lab/midori/';
  mkdirSync(dir,{recursive:true});
  for (const [name,[repo,hash]] of Object.entries(midori)) {
    const response = await fetch('https://dl-cdn.alpinelinux.org/alpine/v3.17/'+repo+'/x86/'+name);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!response.ok || createHash('sha256').update(bytes).digest('hex') !== hash) throw Error(name);
    writeFileSync(dir+name,bytes);
  }
  process.exit(0);
}
createServer(async (req,res)=>{
  if (req.headers.host !== '127.0.0.1:43769') return res.writeHead(403).end();
  if (req.url.startsWith('/apk/')) {
    const name = req.url.slice(5);
    if (!Object.hasOwn(midori,name)) return res.writeHead(404).end();
    try {
      const bytes = readFileSync(homedir()+'/.aglit-ai/development/browser-lab/midori/'+name);
      if (createHash('sha256').update(bytes).digest('hex') !== midori[name][1]) throw Error(name);
      return res.writeHead(200,{'Content-Type':'application/octet-stream','Cross-Origin-Resource-Policy':'same-origin'}).end(bytes);
    } catch { return res.writeHead(503).end(); }
  }
  const file = {'/wiki.mjs':'wiki.mjs','/network.js':'network.js','/wiki':'index.html','/js':'index.html','/midori.json':'midori.json','/counter.html':'counter.html','/':'index.html','/start.sh':'start.sh','/index.html':'index.html','/home.html':'home.html','/gold.html':'gold.html'}[req.url];
  const bytes = assets.get(req.url);
  if (!bytes && typeof file !== 'string') return res.writeHead(404).end();
  res.writeHead(200,{
    'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp',
    'Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'no-store',
    'Content-Type':bytes?'application/octet-stream':file.endsWith('js')?'text/javascript':file.endsWith('.html')?'text/html; charset=utf-8':'text/plain',
  });
  res.end(bytes || readFileSync(new URL(file,import.meta.url)));
}).listen(43769,'127.0.0.1');
