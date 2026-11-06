const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {browserSourceAllowed}=require('./compile.cjs');
const root=path.resolve(__dirname,'../../..');
test('admits the shared provider selector and its presentation-only contracts',async()=>{
 for(const file of ['ui/CustomerProviderModelSelection.tsx','contracts/customer-host-console.ts','contracts/provider-selection.ts'])
  assert.equal(browserSourceAllowed('packages/host-setup-shared/src/'+file),true);
 const esbuild=require(require.resolve('esbuild',{paths:[path.join(root,'packages/host-app')]}));
 const bundle=await esbuild.build({absWorkingDir:root,entryPoints:['packages/host-setup-shared/src/ui/CustomerProviderModelSelection.tsx'],bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',metafile:true,plugins:[{name:'closed-host-browser-source',setup(build){build.onLoad({filter:/.*/},args=>{
  const relative=path.relative(root,args.path).split(path.sep).join('/');
  if(!browserSourceAllowed(relative))throw Error('Unexpected browser input: '+relative);
 });}}]});
 assert.ok(bundle.outputFiles[0].contents.length>0);
});
test('keeps native authority, credentials and unreviewed neighboring modules outside the browser build',()=>{
 for(const file of ['scripts/deploy/release-credentials.cjs','packages/host-app/src/main.ts','packages/host-setup-shared/src/contracts/customer-native-authority.ts','packages/host-setup-shared/src/contracts/provider-selection.evil.ts','packages/host-setup-shared/src/ui/UnreviewedProvider.tsx'])
  assert.equal(browserSourceAllowed(file),false,file);
});
