import {remoteSessionBytesToBase64,remoteSessionBase64ToBytes} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import type { MobileEmployeeTool } from './employeeTool';
import { MOBILE_PROJECT_DRIVE } from './mobileProjectDrive';
import { resolveWorkspacePath, type ComputerWorkspace } from './workspace';

type Operation = Parameters<MobileEmployeeTool['projectSync']['file']>[2];
type Project = {id:string; name:string; path:string; enabled:boolean; team?:string; pickerHidden:boolean};

export class ProjectSmbWorkspace implements ComputerWorkspace {
  private projects = new Map<string, Project>();
  private lifetime = new AbortController();
  close() { this.lifetime.abort(); }
  constructor(private sync: MobileEmployeeTool['projectSync'], private namespace:string, private employee:string, private device:string) {}

  async catalog(team?:string, includeHidden = false, onIncomplete?: () => void) {
    const current = await this.sync.acquireOwner(this.namespace);
    const inventory = await this.sync.list(this.employee,undefined,team);
    current();
    const rows:Project[] = [];
    for (const folder of inventory.folders) {
      const id = folder.account_group_id;
      if (!id || folder.team_id !== team || folder.role !== 'share' ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) continue;
      // The ID keeps duplicate display names and renamed projects addressable.
      rows.push({id,name:folder.name,path:MOBILE_PROJECT_DRIVE+'/'+id,enabled:folder.enabled,team,pickerHidden:folder.picker_hidden === true});
    }
    const names = new Map<string,number>();
    for (const row of rows) names.set(row.name,(names.get(row.name) ?? 0)+1);
    for (const row of rows) {
      if (!team && names.get(row.name)===1 && row.name!=='.' && row.name!=='..' &&
          /^[^/\\:\u0000-\u001f]{1,100}$/.test(row.name) && !rows.some(other=>other.id===row.name))
        row.path = MOBILE_PROJECT_DRIVE+'/'+row.name;
    }
    for (const [key,value] of this.projects) if (value.team === team) this.projects.delete(key);
    for (const row of rows) this.projects.set(row.id,row);
    // Discovery can represent partial results. File operations still require a source.
    if (inventory.account_error) {
      if (onIncomplete) onIncomplete();
      else if (!rows.length) throw Error('Project source unavailable');
    }
    return includeHidden ? rows : rows.filter(row=>!row.pickerHidden);
  }
  private async operation(path:string, action:Operation['Action'], content?:string, expected?:string, binary?:Pick<Operation,'Data'|'Previous'|'Exclusive'>) {
    const normalized = resolveWorkspacePath(path);
    const prefix = path.startsWith('/synced-folders/') ? '/synced-folders/' : MOBILE_PROJECT_DRIVE+'/';
    if (normalized !== path || !path.startsWith(prefix)) throw Error('Choose a project in the drive');
    const [id,...parts] = path.slice(prefix.length).split('/');
    const candidates = () => [...this.projects.values()].filter(row=>!row.team && row.path===MOBILE_PROJECT_DRIVE+'/'+id);
    if (!this.projects.has(id) && !candidates().length) await this.catalog();
    const aliases = candidates();
    const project = this.projects.get(id) ?? (aliases.length===1 ? aliases[0] : undefined);
    if (!project?.enabled) throw Error('Open an enabled project from the shared drive');
    const current = await this.sync.acquireOwner(this.namespace);
    const result = await this.sync.file(project.id,project.team,{Action:action,Path:parts.join('/'),Content:content,Expected:expected,...binary},
      {namespace:this.namespace,employee:this.employee,device:this.device},this.lifetime.signal);
    current();
    return result;
  }
  async list(path:string) {
    if (path===MOBILE_PROJECT_DRIVE || path==='/synced-folders')
      return (await this.catalog()).filter(row=>row.enabled).map(row=>({name:row.path.slice(MOBILE_PROJECT_DRIVE.length+1),path:row.path,kind:'directory' as const}));
    const result = await this.operation(path,'list');
    return (result.entries ?? []).map(item=>{
      if (!item.name || /[/\\\u0000]/.test(item.name) || item.name==='.' || item.name==='..') throw Error('Invalid project entry');
      return {name:item.name,path:path+'/'+item.name,kind:item.directory?'directory' as const:'file' as const};
    });
  }
  async readBytes(path:string) {
    return remoteSessionBase64ToBytes((await this.operation(path,'readBytes')).data ?? '');
  }
  async writeBytes(path:string,data:Uint8Array,expected?:Uint8Array|null) {
    if (data.length>16*1024*1024 || (expected && expected.length>16*1024*1024)) throw Error('File exceeds 16 MiB');
    await this.operation(path,'writeBytes',undefined,undefined,{Data:remoteSessionBytesToBase64(data),
      Previous:expected instanceof Uint8Array ? remoteSessionBytesToBase64(expected) : undefined,Exclusive:expected===null});
  }
  async read(path:string) { return (await this.operation(path,'read')).text; }
  async write(path:string,content:string,expected?:string) { await this.operation(path,'write',content,expected); }
  async edit(path:string,oldText:string,newText:string) {
    const original=await this.read(path);
    const at=original.indexOf(oldText);
    if (!oldText || at<0 || original.indexOf(oldText,at+1)>=0) throw Error('Choose text that occurs exactly once');
    await this.write(path,original.slice(0,at)+newText+original.slice(at+oldText.length),original);
  }
  async mkdir(path:string) { await this.operation(path,'mkdir'); }
  async remove(path:string) { await this.operation(path,'remove'); }
}
