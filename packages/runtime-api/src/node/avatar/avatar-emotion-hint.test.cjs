const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const esbuild=require('esbuild');
const output=esbuild.buildSync({entryPoints:[path.join(__dirname,'avatar-emotion-hint.ts')],bundle:true,platform:'node',format:'cjs',write:false}).outputFiles[0].text;
const loaded={exports:{}};vm.runInNewContext(output,{module:loaded,exports:loaded.exports,require});
const {avatarEmotionHint}=loaded.exports;
test('emotion hint requires enabled avatar mode and active voice; missing or invalid state is quiet',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'avatar-hint-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'storybook.json');assert.equal(avatarEmotionHint(root,true),null);
 for(const state of [{version:1,enabled:false},{version:2,enabled:true}]){fs.writeFileSync(file,JSON.stringify(state));assert.equal(avatarEmotionHint(root,true),null);}
 fs.writeFileSync(file,JSON.stringify({version:1,enabled:true}));assert.equal(avatarEmotionHint(root,false),null);assert.match(avatarEmotionHint(root,true),/state.actions/);assert.match(avatarEmotionHint(root,true),/play_action/);
 fs.writeFileSync(file,'invalid');assert.equal(avatarEmotionHint(root,true),null);
});
