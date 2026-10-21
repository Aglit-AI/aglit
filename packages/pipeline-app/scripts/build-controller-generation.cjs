'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {build}=require('esbuild');
const {createManifest}=require('../src/pipeline-controller-manifest.cjs');
async function main(){
 const root=fs.realpathSync(path.resolve(__dirname,'../../..')),commit=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',timeout:5000}).trim();
 if(!/^[a-f0-9]{40}$/.test(commit))throw Error('Frozen controller source required');
 const entry='packages/pipeline-app/dist/controller/pipeline-controller-worker.cjs';
 fs.mkdirSync(path.dirname(path.join(root,entry)),{recursive:true,mode:0o700});
 await build({entryPoints:[path.join(root,'packages/pipeline-app/src/pipeline-controller-worker.ts')],outfile:path.join(root,entry),platform:'node',format:'cjs',target:'node22',bundle:true,legalComments:'none',nodePaths:(process.env.NODE_PATH||'').split(path.delimiter).filter(Boolean),
  plugins:[{name:'immutable-source-cjs',setup(builder){
   // Preserve source CJS __dirname and its canonical script/resource relationships.
   // Every external source below is included in the immutable manifest.
   builder.onResolve({filter:/\.cjs$/},args=>({path:path.resolve(args.resolveDir,args.path),external:true}));
  }}]});
 const prefixes=['packages/pipeline-app/src/','packages/pipeline-app/scripts/','packages/pipeline-app/data/','packages/host-setup-shared/src/contracts/','packages/types/src/pipeline-native-execution.ts','scripts/deploy/','scripts/dev/','scripts/install/'];
 const tracked=execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8',timeout:5000,maxBuffer:4*1024*1024}).split('\0').filter(name=>name&&prefixes.some(prefix=>name.startsWith(prefix)));
 const rootInputs=['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc','.nvmrc'].filter(name=>fs.existsSync(path.join(root,name)));
 const files=[...new Set([...rootInputs,...tracked.filter(name=>fs.existsSync(path.join(root,name))),entry])];
 const manifest=createManifest({root,sourceCommit:commit,entry,files});
 const output=path.join(root,'packages/pipeline-app/dist/controller/manifest.json');
 fs.writeFileSync(output,JSON.stringify(manifest),{flag:'wx',mode:0o600});
}
if(require.main===module)main().catch(()=>{console.error('Controller generation compilation failed');process.exitCode=1;});
module.exports={main};
