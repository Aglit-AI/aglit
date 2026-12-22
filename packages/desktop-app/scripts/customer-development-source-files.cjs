'use strict';
// One declared source closure for cold preparation and immutable compilation.
const path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'../../..'),windows=process.platform==='win32';
const prefixes=['packages/runtime-api','packages/runtime-ui','packages/edition-spi','ee/packages','packages/desktop-app/api','packages/desktop-app/electron','packages/desktop-app/controller-support','packages/desktop-app/shared','packages/desktop-app/scripts','packages/desktop-app/src','packages/host-app/electron','packages/host-app/schema','packages/host-setup-shared','packages/model-proxy-service/src','packages/types','packages/crypto','packages/sdk','packages/shared-ui','packages/public-api-client','packages/public-api/src/worker','packages/pipeline-app/src','packages/pipeline-app/scripts','packages/root-workspace','packages/chrome-extension','scripts/dev','scripts/install','scripts/build','scripts/deploy','scripts/sync','scripts/config','scripts/utils','scripts/vm/windows','patches'];
const exact=['packages/desktop-app/package.json','packages/desktop-app/tsconfig.json','packages/desktop-app/tsconfig.electron.json','packages/desktop-app/vite.config.ts','packages/desktop-app/index.html','packages/desktop-app/resources/python-venvs/darwin/manifest.json','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','tsconfig.base.json','nx.json','.npmrc','api.openapi.yaml','runtime-api.openapi.yaml','remote-api.openapi.yaml','packages/desktop-app/store-controller/managed-viewer-route-policy.ts','packages/desktop-app/windows-store-identity.json','scripts/vm/mac/customer-vendor-consumer.schema.json','assets/icons/icon.icns','assets/icons/icon.png'];
const excludedSegment=/^(?:node_modules|dist(?:-.*)?|\.cache|\.git|coverage|proof|workspaces|\.build|\.dev)$/;
// Synced projects intentionally omit .git; walk the same declared closure on disk instead.
// Mirrors .gitignore entries for generated output inside the closure.
const syncedOnlySegment=/^(?:\.turbo|out|release|__pycache__|\.venv|venv|target|\.DS_Store|.*\.tsbuildinfo)$/;
const syncedOnlyPath=/^packages\/(?:desktop-app\/api|runtime-ui)\/src\/generated$/;
function walkDeclaredClosure(){
 const fs=require('node:fs'),out=[];
 const visit=rel=>{const abs=path.join(root,rel);let st;try{st=fs.lstatSync(abs);}catch{return;}
  if(st.isSymbolicLink())return;
  if(st.isFile()){out.push(rel.split(path.sep).join('/'));return;}
  if(!st.isDirectory())return;
  for(const name of fs.readdirSync(abs)){const child=path.join(rel,name);if(excludedSegment.test(name)||syncedOnlySegment.test(name)||name.startsWith('.env')||syncedOnlyPath.test(child.split(path.sep).join('/')))continue;visit(child);if(out.length>10000)return;}};
 for(const p of [...exact,...prefixes])visit(p);
 return out;
}
function selectedDevelopmentSourceFiles(){
 if(!require('node:fs').existsSync(path.join(root,'.git'))){
  console.warn(`[dev-source] ${root} has no .git (synced project); selecting the declared source closure from disk`);
  const selected=[...new Set(walkDeclaredClosure())].filter(p=>!/[\\\r\n\x00]/.test(p)&&!p.split('/').some(s=>!s||s==='.'||s==='..')).sort();
  if(!selected.length||selected.length>10000)throw Error(`Bounded public Desktop source required (synced project selected ${selected.length} files)`);return selected;
 }
 const deleted=new Set(cp.execFileSync(windows?'git':'/usr/bin/git',['-C',root,'ls-files','--deleted','-z','--',...exact,...prefixes],{timeout:10000,maxBuffer:16*1024**2}).toString('utf8').split('\0').filter(Boolean));
 const selected=cp.execFileSync(windows?'git':'/usr/bin/git',['-C',root,'ls-files','--cached','--others','--exclude-standard','-z','--',...exact,...prefixes],{timeout:10000,maxBuffer:16*1024**2}).toString('utf8').split('\0').filter(Boolean).filter(p=>
  !deleted.has(p)&&!p.split('/').some(s=>/^(?:node_modules|dist(?:-.*)?|\.cache|\.git|coverage|proof|workspaces|\.build|\.dev)$/.test(s)||s.startsWith('.env'))&&!/[\\\r\n\x00]/.test(p)&&!p.split('/').some(s=>!s||s==='.'||s==='..')).sort();
 if(!selected.length||selected.length>10000)throw Error('Bounded public Desktop source required');return selected;
}
module.exports={selectedDevelopmentSourceFiles};
