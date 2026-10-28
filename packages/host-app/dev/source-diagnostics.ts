// Only source-owned stage names leave the development entry. Never include a
// caught error, command, stderr line, path, credential or provider response.
const phases = ['request','native-admission','guest-inspection','public-runtime-stop','node-preparation','source-packet',
  'source-resume','native-resources','source-transfer-size','source-transfer','guest-preparation','container-signing',
  'host-services','capture-consent','guest-runtime-start','source-launcher','host-window','lease','cleanup'] as const;
type Phase = typeof phases[number];
const guestPhases = ['stage-input','stage-owner','stage-manifest','stage-directory','stage-archive','stage-list','stage-unpack',
  'stage-payload','stage-worker','stage-workspace','stage-storage-full','stage-output-limit','stage-fleet','stage-native','stage-signature','stage-permissions','source',
  'dependencies','prepare-electron','first-login-assistant','browser-first-launch','stage-electron-signature','start'] as const;
type GuestPhase = typeof guestPhases[number];
type Observation = {phase:Phase;guestPhase?:GuestPhase;launcherStatus?:'inspection-unavailable'|'unloaded'|'exited'};
export class SourceDevelopmentDiagnostics {
  private current:Observation = {phase:'request'};
  private firstFailure:Observation|undefined;
  constructor(private readonly emit:(event:object)=>void=()=>{}){}
  at(phase:Phase){this.current={phase};this.emit({kind:'aglit-existing-mas-source-progress-v1',...this.current});}
  failed(){this.firstFailure??={...this.current};}
  result(){return {kind:'aglit-existing-mas-source-unavailable-v1',...(this.firstFailure??this.current)};}
  guest(line:string){
    // Bound individual records and accept exact keys before copying enums.
    if(Buffer.byteLength(line)>512)return;
    let event:any;try{event=JSON.parse(line)}catch{return}
    if(!event||typeof event!=='object'||Array.isArray(event)||!guestPhases.includes(event.phase))return;
    const keys=Object.keys(event).sort().join(',');
    if(keys==='kind,phase'&&['aglit-development-source-progress-v1','aglit-development-source-failed-v1'].includes(event.kind)){
      this.current={...this.current,guestPhase:event.phase};
    }else if(keys==='kind,phase,status'&&event.kind==='aglit-development-launcher-failed-v1'&&event.phase==='start'&&
      ['inspection-unavailable','unloaded','exited'].includes(event.status)){
      this.current={...this.current,guestPhase:'start',launcherStatus:event.status};
    }else return;
    this.emit({kind:'aglit-existing-mas-source-progress-v1',...this.current});
  }
}
