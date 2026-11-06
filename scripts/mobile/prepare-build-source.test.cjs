const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {validateBuildDependencies}=require('./prepare-build-source.cjs');
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mobile-source-injection-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const write=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));};
 const link=(file,target)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.symlinkSync(path.relative(path.dirname(file),target),file);};
 write(path.join(root,'packages/mobile-app/package.json'),{name:'@aglit-ai/mobile-app',dependencies:{'@aglit-ai/public-api-client':'workspace:*'}});
 const authored=path.join(root,'packages/public-api-client'),copy=path.join(root,'node_modules/.pnpm/owned-peer-context/node_modules/@aglit-ai/public-api-client');
 const manifest={name:'@aglit-ai/public-api-client',dependencies:{'@aglit-ai/crypto':'workspace:*'}};
 for(const directory of [authored,copy]){write(path.join(directory,'package.json'),manifest);write(path.join(directory,'src/index.ts'),'export const source = 1;\n');}
 write(path.join(root,'packages/crypto/package.json'),{name:'@aglit-ai/crypto',dependencies:{'@serenity-kit/opaque':'1.2.3'}});
 write(path.join(root,'node_modules/@serenity-kit/opaque/package.json'),{name:'@serenity-kit/opaque',version:'1.2.3'});
 link(path.join(root,'node_modules/@aglit-ai/crypto'),path.join(root,'packages/crypto'));
 const entry=path.join(root,'packages/mobile-app/node_modules/@aglit-ai/public-api-client');link(entry,copy);
 return {root,authored,copy,entry,write,link};
}
test('accepts a byte-identical injected workspace only inside the selected source store',t=>{
 const f=fixture(t);assert.equal(validateBuildDependencies(f.root).root,f.root);
 fs.unlinkSync(f.entry);f.link(f.entry,f.authored);assert.equal(validateBuildDependencies(f.root).root,f.root);
});
for(const [name,mutate]of [
 ['changed native source',f=>f.write(path.join(f.copy,'src/index.ts'),'export const source = 2;')],
 ['extra native source',f=>f.write(path.join(f.copy,'src/extra.ts'),'unexpected')],
 ['changed manifest',f=>f.write(path.join(f.copy,'package.json'),{name:'@aglit-ai/public-api-client',dependencies:{}})],
 ['source symlink',f=>{const file=path.join(f.copy,'src/index.ts');fs.unlinkSync(file);fs.symlinkSync(path.join(f.authored,'src/index.ts'),file);}],
 ['copy outside the selected store',f=>{fs.unlinkSync(f.entry);const other=path.join(f.root,'outside-store');fs.renameSync(f.copy,other);f.link(f.entry,other);}],
])test('rejects '+name,t=>{const f=fixture(t);mutate(f);assert.throws(()=>validateBuildDependencies(f.root));});
