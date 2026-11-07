const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const ts=require('typescript'),esbuild=require('esbuild'),crypto=require('node:crypto');
const repo=path.resolve(__dirname,'../../../../../..');
function sourceModule(entry){
 const output=esbuild.buildSync({entryPoints:[entry],bundle:true,platform:'node',format:'cjs',write:false}).outputFiles[0].text;
 const loaded={exports:{}};
 vm.runInNewContext(output,{module:loaded,exports:loaded.exports,require,structuredClone,console});
 return loaded.exports;
}
const persona=sourceModule(path.join(repo,'packages/types/src/employee-persona-defaults.ts'));
const scenes=sourceModule(path.join(repo,'packages/types/src/storybook-avatar.ts'));
const {EmployeeProfileStore,normalizeEmployeeAssets}=require(path.join(repo,'packages/runtime-api/provider/employee-profiles.cjs'));
// Exercise the real createAgent method with the real profile store, without changing a user's installed profile.
const file=path.join(__dirname,'employee-management-service.ts'),source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);
const declaration=source.statements.find(node=>ts.isClassDeclaration(node)&&node.name.text==='EmployeeManagementService');
const method=declaration.members.find(node=>ts.isMethodDeclaration(node)&&node.name.getText(source)==='createAgent').getText(source);
const normalizeContexts=declaration.members.find(node=>ts.isMethodDeclaration(node)&&node.name.getText(source)==='normalizeNativeToolContexts').getText(source);
const loaded={exports:{}};
vm.runInNewContext(ts.transpileModule('class Subject { '+method+' '+normalizeContexts+' }; module.exports=Subject;',{
 compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText,{module:loaded,exports:loaded.exports,crypto,ROOT_EMPLOYEE_ID:'root-agent',normalizeEmployeeAssets,
 withEmployeeVoiceDefaults:persona.withEmployeeVoiceDefaults,verboseLog:()=>{},assertCustomerModelSelection:async()=>{}});
test('actual creation method persists matching male/female voices and GIF defaults',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-create-persona-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const saved=path.join(root,'profiles.json');
 const subject=new loaded.exports();
 subject.profiles=new EmployeeProfileStore({read:async()=>[],write:async profiles=>fs.writeFileSync(saved,JSON.stringify(profiles))});
 await subject.profiles.load();
 subject.generateUniqueName=async name=>subject.profiles.records.size>1?name+' 2':name;
 subject.ensureAlwaysEnabledToolIds=ids=>ids;
 subject.validateAgentConfig=async config=>({isValid:Boolean(config.name&&config.id),errors:[],warnings:[]});
 const create=(name,providerSettings={})=>subject.createAgent({name,systemPrompt:'Persona test',toolIds:[],providerSettings});
 const male=await create('Lucas'),female=await create('Luna');
 assert.equal(male.providerSettings.voiceGender,'masculine');assert.equal(male.providerSettings.realtimeVoice,'cove');
 assert.equal(female.providerSettings.voiceGender,'feminine');assert.equal(female.providerSettings.realtimeVoice,'juniper');
 assert.equal(male.providerSettings.ttsVoice,undefined,'no hardcoded female Cartesia voice');
 for(const employee of [male,female]){
  const scene=scenes.defaultStorybookForEmployee(employee.name,employee.providerSettings.voiceGender);
  assert.equal(scene.avatar.format,'gif');
  assert.ok(fs.existsSync(path.join(repo,'packages/runtime-ui/src/assets/avatars',path.basename(scene.avatar.url))));
 }
 const duplicate=await create('Lucas');
 assert.equal(duplicate.name,'Lucas 2');
 assert.equal(duplicate.providerSettings.voiceGender,'masculine');
 const explicit=await create('Lucas',{voiceGender:'feminine',realtimeVoice:'juniper'});
 assert.equal(explicit.providerSettings.realtimeVoice,'juniper');
 assert.equal(JSON.parse(fs.readFileSync(saved,'utf8')).length,4);
 await assert.rejects(subject.createAgent({id:'root-agent',name:'Lucas'}),/code-managed/);
});
