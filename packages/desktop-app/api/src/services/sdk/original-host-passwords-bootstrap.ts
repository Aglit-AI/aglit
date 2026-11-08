import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { container } from 'tsyringe';
import { DesktopService } from '../core/desktop-automation-service';
import { MacOSDesktopAutomation } from '../tool/first-party-providers/desktop/platforms/macos/MacOSDesktopAutomation';
import { DesktopSystemPromptController } from '../core/desktop/desktop-system-prompt-controller';
import { PathManager } from '../../utils/path-manager';

let active = false;
/** Private native SDK only. Credential bytes travel once through an owner FIFO. */
export async function bootstrapOriginalHostPasswords(input: Record<string,string>) {
  if (active || process.platform !== 'darwin' || !process.versions.electron ||
      process.env.AGLIT_LOCAL_GUEST === '1' ||
      !/^[A-F0-9-]{36}$/.test(input.hardware_uuid ?? '') ||
      input.username !== os.userInfo().username ||
      (!['owner-passwords-bootstrap-preflight','owner-passwords-focus-probe','owner-passwords-window-focus'].includes(input.action)&&!/^owner-passwords-[a-f0-9-]{36}\.fifo$/.test(input.pipe ?? '')))
    throw Error('Original signed host and owner FIFO required');
  active = true;
  const scope = {employeeId:'owner-native-passwords-bootstrap',sessionId:input.pipe?.slice(0,-5)??'preflight'};
  const deadline = Date.now()+30000;
  let descriptor: number | undefined;
  let bytes: Buffer | undefined;
  let secret = '';
  let credentialConsumed = false;
  let desktop: DesktopService | undefined;
  let fieldController: DesktopSystemPromptController | undefined;
  const authorize = async () => {
    if (Date.now()>deadline || os.userInfo().username!==input.username)
      throw Error('Original host changed');
    const hardware=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:3000});
    if (!hardware.includes('"IOPlatformUUID" = "'+input.hardware_uuid+'"'))
      throw Error('Original host changed');
  };
  try {
    await authorize();
    desktop=container.resolve<DesktopService>('DesktopService');
    const observer=new MacOSDesktopAutomation();
    const observationOnly=['owner-passwords-focus-probe','owner-passwords-bootstrap-preflight','owner-passwords-window-focus'].includes(input.action);
    fieldController=new DesktopSystemPromptController({
      captureSystemPromptFrame:async()=>null,
      prepareSystemPromptInput:()=>desktop!.prepareSystemPromptInput(),
      getWindows:app=>observer.getWindows(app),
      getAccessibilityTree:request=>observer.getAccessibilityTree(request),
      focusWindow:(app,id,name,pid)=>observer.focusWindow(id,app,name,pid),
      clickInProcess:(pid,x,y,type,options)=>desktop!.clickInProcess(pid,x,y,type,options),
      typeToProcess:(pid,text,options)=>observationOnly||options?.sensitive!==true
        ?Promise.resolve({success:false,error:'Credential input unavailable in observation probe'})
        :desktop!.typeToProcess(pid,text,options),
      sendKeyToProcess:(pid,key,options)=>observationOnly
        ?Promise.resolve({success:false,error:'Key input unavailable in observation probe'})
        :desktop!.sendKeyToProcess(pid,key,options),
    });
    const challenge=await fieldController.inspect(scope,authorize);
    if(challenge.status!=='pending'||!challenge.challenge_id||
        challenge.prompt?.app_id!=='com.apple.Passwords'||
        challenge.prompt.credential_type!=='system'||!challenge.prompt.requires_authentication||
        !challenge.prompt.text.includes('Passwords Is Locked')){
      let observationDiagnostic;
      let passwordWindowCount=0;
      const observations=[];
      if(input.action==='owner-passwords-bootstrap-preflight'){
        try{
          const windows=await desktop.getWindows('com.apple.Passwords');
          passwordWindowCount=windows.length;
          for(const window of windows.slice(0,4)){
            const observed=await new MacOSDesktopAutomation().getAccessibilityTree({appId:'com.apple.Passwords',processId:window.ownerProcessId,windowId:Number(window.id),windowBounds:window.bounds,systemPrompt:true,maxDepth:3});
            observationDiagnostic=observed.systemPromptObservationDiagnostic;
            observations.push({windowId:Number(window.id),pid:window.ownerProcessId,success:observed.success,diagnostic:observed.systemPromptObservationDiagnostic,readiness:observed.systemPromptReadiness,readinessDiagnostic:observed.systemPromptReadinessDiagnostic});
          }
        }catch(error){observationDiagnostic=error instanceof Error&&/permission|accessibility/i.test(error.message)?'permission':'native-observation-unavailable';}
      }
      return {status:challenge.status,nativeStage:challenge.native_stage,readinessProbeVersion:1,passwordWindowCount,observations,observationDiagnostic,credentialConsumed:false};
    }
    if(['owner-passwords-focus-probe','owner-passwords-window-focus'].includes(input.action)){
      const focused=await fieldController!.focusCredentialField(scope,challenge.challenge_id,authorize,input.action!=='owner-passwords-window-focus');
      return {status:focused.status,readinessProbeVersion:1,guardedNativeInputReady:true,readiness:focused.prompt?.readiness,
        focusClickAttempted:['field-click','confirmation'].includes(focused.response_stage??''),responseStage:focused.response_stage,
        credentialConsumed:false,credentialInputAttempted:false,submissionAttempted:false,inputSubmitted:false};
    }
    if(input.action==='owner-passwords-bootstrap-preflight'){
      await desktop.prepareSystemPromptInput();
      await authorize();
      const windows=await desktop.getWindows('com.apple.Passwords');
      const exact=windows.filter(window=>Number(window.id)===challenge.prompt!.window_id&&window.ownerProcessId===challenge.prompt!.pid);
      if(exact.length!==1)throw Error('Original native prompt changed');
      // A fresh observer keeps diagnostics current without replacing shared sessions or prompts.
      const observation=await new MacOSDesktopAutomation().getAccessibilityTree({
        appId:'com.apple.Passwords',processId:challenge.prompt.pid,windowId:challenge.prompt.window_id,
        windowBounds:exact[0].bounds,systemPrompt:true,maxDepth:3,includeAttributes:true});
      if(!observation.success)throw Error('Original native observation unavailable');
      const focusAdmission=await new MacOSDesktopAutomation().inspectWindowFocus(challenge.prompt.window_id,'com.apple.Passwords',challenge.prompt.pid);
      return {status:'verified_original_passwords_unlock',capabilityVersion:1,readinessProbeVersion:1,guardedNativeInputReady:true,focusAdmission,readiness:observation.systemPromptReadiness,readinessDiagnostic:observation.systemPromptReadinessDiagnostic,credentialConsumed:false};
    }
    const directory=fs.realpathSync(path.join(PathManager.getUserDataPath(),'ipc'));
    const folder=fs.statSync(directory);
    if(folder.uid!==process.getuid?.() || (folder.mode&0o077)!==0)
      throw Error('Owner-private IPC directory required');
    const filename=path.join(directory,input.pipe);
    const initial=fs.lstatSync(filename);
    if(!initial.isFIFO()||initial.uid!==process.getuid?.()||(initial.mode&0o777)!==0o600||
        initial.nlink!==1||Date.now()-initial.mtimeMs>30000)
      throw Error('Fresh owner-private FIFO required');
    descriptor=fs.openSync(filename,fs.constants.O_RDONLY|fs.constants.O_NONBLOCK|fs.constants.O_NOFOLLOW);
    const opened=fs.fstatSync(descriptor);
    if(!opened.isFIFO()||opened.ino!==initial.ino||opened.dev!==initial.dev)
      throw Error('Original FIFO changed');
    // One consumer; unlink immediately so no later request can reuse this pipe.
    fs.unlinkSync(filename);
    bytes=Buffer.alloc(2049);let length=0;
    while(Date.now()<deadline){
      let count=0;
      try{count=fs.readSync(descriptor,bytes,length,bytes.length-length,null);}
      catch(error){if((error as NodeJS.ErrnoException).code!=='EAGAIN')throw error;}
      if(count>0){length+=count;if(length>2048)throw Error('Bounded credential required');}
      else if(length>0)break;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    secret=bytes.subarray(0,length).toString('utf8');bytes.fill(0);
    if(!secret||secret.length>512||/[\x00-\x1f\x7f]/.test(secret))throw Error('Invalid protected credential');
    await authorize();
    const result=await fieldController.respond(scope,challenge.challenge_id,'allow_once',authorize,async()=>{
      if(credentialConsumed)throw Error('Credential already consumed');credentialConsumed=true;
      return {username:input.username,password:secret};
    });
    return {status:result.status,credentialConsumed,responseStage:result.response_stage,credentialInputAttempted:result.credential_input_attempted,submissionAttempted:result.submission_attempted,inputSubmitted:result.input_submitted,nativeErrorCategory:result.native_error_category};
  }catch{return {status:'protected_passwords_bootstrap_failed',credentialConsumed,credentialValuesLogged:false};}
  finally{secret='';bytes?.fill(0);if(descriptor!==undefined)fs.closeSync(descriptor);fieldController?.close(scope);desktop?.closeSystemPrompts(scope);active=false;}
}
