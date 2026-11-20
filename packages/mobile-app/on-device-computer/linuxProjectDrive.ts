import type { LinuxComputer } from './linuxComputer';
import { MOBILE_PROJECT_DRIVE } from './folderSyncStorage';

type Project = { id:string; name:string; path:string; enabled:boolean; team?:string; source:string };
const token = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const projections = new WeakMap<LinuxComputer,{pending:Promise<void>;saved?:string}>();
const quote = (value:string) => "'" + value.replace(/'/g, "'\"'\"'") + "'";

// This runs inside the selected unprivileged guest through its existing private
// execution capability. Sync IO keeps its original no-follow storage boundary.
const projectLinks = String.raw`import json,os,re,stat,sys,uuid
root=${JSON.stringify(MOBILE_PROJECT_DRIVE)}
projects=json.loads(sys.argv[1])
valid=lambda name:isinstance(name,str) and 0<len(name)<=100 and not name.startswith('.') and name!='folder-sync' and not re.search(r'[<>:"/\\|?*\x00-\x1f]',name)
source=re.compile(r'^folder-sync/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}/source$')
assert isinstance(projects,dict) and len(projects)<=1000
assert all(valid(name) and isinstance(target,str) and source.fullmatch(target) for name,target in projects.items())
fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
private=os.open('folder-sync',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
record='.project-drive-links.json'
previous={}
try:
 try:
  saved=os.open(record,os.O_RDONLY|os.O_NONBLOCK|os.O_NOFOLLOW,dir_fd=private)
  with os.fdopen(saved,'r') as stream:
   assert stat.S_ISREG(os.fstat(stream.fileno()).st_mode)
   previous=json.loads(stream.read(262145))
  assert isinstance(previous,dict) and len(previous)<=1000
  assert all(valid(name) and isinstance(target,str) and source.fullmatch(target) for name,target in previous.items())
 except FileNotFoundError:pass
 for name,target in projects.items():
  current=os.dup(fd)
  try:
   for part in target.split('/'):
    child=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=current)
    os.close(current);current=child
  finally:os.close(current)
  try:
   observed=os.readlink(name,dir_fd=fd)
   if observed==target:continue
   if previous.get(name)!=observed:raise ValueError('A local folder already uses this project name')
   os.unlink(name,dir_fd=fd)
  except FileNotFoundError:pass
  except OSError as error:
   if error.errno==22:raise ValueError('A local folder already uses this project name')
   raise
  os.symlink(target,name,dir_fd=fd)
 for name,target in previous.items():
  if name in projects:continue
  try:
   if os.readlink(name,dir_fd=fd)==target:os.unlink(name,dir_fd=fd)
  except (FileNotFoundError,OSError):pass
 temporary=record+'.'+uuid.uuid4().hex
 try:
  saved=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=private)
  with os.fdopen(saved,'w') as stream:
   json.dump(projects,stream);stream.flush();os.fsync(stream.fileno())
  os.rename(temporary,record,src_dir_fd=private,dst_dir_fd=private)
 finally:
  try:os.unlink(temporary,dir_fd=private)
  except FileNotFoundError:pass
finally:os.close(private);os.close(fd)
`;

export async function linuxProjectDirectories(computer:LinuxComputer, teamId?:string) {
  const root=MOBILE_PROJECT_DRIVE+'/folder-sync', projects=new Map<string,Project>();
  const binding=await computer.syncStorage({method:'binding'});
  if(binding.projectRoot!==root)throw Error('Unexpected Linux project storage binding');
  for(const employee of await computer.workspace.list(root)) {
    if(employee.kind!=='directory'||!token.test(employee.name))continue;
    for(const folder of await computer.workspace.list(employee.path)) {
      if(folder.kind!=='directory'||!token.test(folder.name))continue;
      const entries=await computer.workspace.list(folder.path+'/state');
      if(!entries.some(entry=>entry.name==='config.json'&&entry.kind==='file'))continue;
      const saved=JSON.parse(await computer.workspace.read(folder.path+'/state/config.json'));
      if(typeof saved?.folder?.name!=='string'||typeof saved.folder.account_group_id!=='string')continue;
      const name=saved.folder.name.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').replace(/[. ]+$/,'').trim().slice(0,100);
      if(!name||name.startsWith('.')||name==='folder-sync')continue;
      await computer.workspace.list(folder.path+'/source');
      const project:Project={id:saved.folder.account_group_id,name,path:MOBILE_PROJECT_DRIVE+'/'+name,enabled:saved.folder.enabled===true,source:'folder-sync/'+employee.name+'/'+folder.name+'/source',...(typeof saved.folder.team_id==='string'?{team:saved.folder.team_id}:{})};
      const key=name.toLowerCase(),previous=projects.get(key);
      if(previous&&previous.id!==project.id&&previous.enabled&&project.enabled)throw Error('Two projects use the same drive folder name');
      if(!previous||project.enabled&&!previous.enabled)projects.set(key,project);
    }
  }
  const catalog=[...projects.values()].sort((a,b)=>a.name.localeCompare(b.name));
  const links=Object.fromEntries(catalog.map(project=>[project.name,project.source]));
  let projection=projections.get(computer);
  if(!projection){projection={pending:Promise.resolve()};projections.set(computer,projection);}
  const state=projection, encoded=JSON.stringify(links);
  const update=state.pending.then(async()=>{
    if(state.saved===encoded)return;
    const result=await computer.execute('python3 -c '+quote(projectLinks)+' '+quote(encoded),MOBILE_PROJECT_DRIVE,undefined,true);
    if(result.exitCode!==0)throw Error(result.text||'Project drive could not update');
    state.saved=encoded;
  });
  state.pending=update.catch(()=>{});
  await update;
  return catalog.filter(project=>!project.team||project.team===teamId).map(({source,team,...project})=>project);
}
