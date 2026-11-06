'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),Module=require('node:module'),esbuild=require('esbuild');
function load(file){const m=new Module(file,module);m.filename=file;m.paths=module.paths;m._compile(esbuild.transformSync(fs.readFileSync(file,'utf8'),{loader:'ts',format:'cjs'}).code,file);return m.exports;}
const {resolveProjectDirectory,browseProjectDirectory}=load(path.join(__dirname,'project-directory.ts'));
test('project cwd must be an existing absolute directory and resolves original links',async t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'project-directory-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(path.join(root,'project'));fs.writeFileSync(path.join(root,'file'),'authored');
 for(const input of ['relative','',root+'\0',path.join(root,'absent'),path.join(root,'file')])await assert.rejects(resolveProjectDirectory(input));
 fs.symlinkSync(path.join(root,'project'),path.join(root,'link'),'dir');assert.equal(await resolveProjectDirectory(path.join(root,'link')),path.join(root,'project'));
 const result=await browseProjectDirectory(root);assert.deepEqual(result.directories.map(v=>v.name),['link','project']);assert.equal(result.parent,path.dirname(root));
});
const {teamProjectDirectories}=load(path.resolve(__dirname,'../../../../../runtime-ui/src/components/chat/new-chat/teamProjectDirectory.ts'));
test('team discovery includes authorized synced paths without registering browser history',()=>{
 const folder={id:'one',account_group_id:'group',name:'Team project',local_path:'/home/dev/project',enabled:true};const settings={employee_id:'team',folders:[folder,{...folder,id:'replica'},{...folder,id:'plain',account_group_id:undefined,local_path:'/other'},{...folder,id:'bad',local_path:'relative'}]};
 assert.deepEqual(teamProjectDirectories(settings),[folder]);assert.throws(()=>teamProjectDirectories({...settings,account_error:'authorization revoked'}));
});
