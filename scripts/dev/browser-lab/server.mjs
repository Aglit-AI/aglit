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
createServer((req,res)=>{
  if (req.headers.host !== '127.0.0.1:43769') return res.writeHead(403).end();
  const file = {'/':'index.html','/start.sh':'start.sh','/index.html':'index.html','/home.html':'home.html','/gold.html':'gold.html'}[req.url];
  const bytes = assets.get(req.url);
  if (!bytes && typeof file !== 'string') return res.writeHead(404).end();
  res.writeHead(200,{
    'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp',
    'Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'no-store',
    'Content-Type':bytes?'application/octet-stream':file.endsWith('.html')?'text/html; charset=utf-8':'text/plain',
  });
  res.end(bytes || readFileSync(new URL(file,import.meta.url)));
}).listen(43769,'127.0.0.1');
