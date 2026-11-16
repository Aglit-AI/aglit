import { normalizeEmployeeVoiceSettings, DEFAULT_AGENT_HINTS, resolveAgentHints, validateAgentHints } from '@aglit-ai/types';
import { container } from 'tsyringe';
import type { EmployeeManagementService } from '../agent/employee-management-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readAgentCodexMemories, updateAgentCodexMemory } from './codex-memory-view';
import { createCodexNativeMemoryBackend } from './codex-federated-memories';
import { createCodexMemoryAccountAuthority } from './codex-memory-account-authority';
import { getAgentSkillsOverview } from '../skills/skills-service';
import { clearAgentSkills, writeAgentSkills } from '../agent/agent-skills-storage';
import { listGlobalSkillsForAgent, updateGlobalSkill } from '../skills/global-skills-service';
import { validateModelOperation } from '../../routers/model-connections-router';

const sections: Record<string,string[]> = {
  overview:[], name:['name','voice_gender'], prompt:['system_prompt'], approvals:['enable_autopilot_by_default','risk_instructions'],
  hints:['hints'], skills:['text'], skill:['skill_id','name','description','content','actions'],
  memories:['name','text','expected_text'],
};
export async function agentSettings(storage:FileStorageManager,args:Record<string,any>,assertCurrent:()=>Promise<unknown>,sharedMemoryOwner=false) {
  const {action,employee_id:employeeId,section} = args;
  const write=action==='update_agent_settings';
  if (!['get_agent_settings','update_agent_settings'].includes(action) || !sections[section] ||
      typeof employeeId!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(employeeId) ||
      Object.keys(args).some(key=>!['action','employee_id','section','x_aglit_ai_tool_reason','x_aglit_ai_risk_score','x_aglit_ai_approval_request','x_aglit_ai_tool_approval_image',...(write?sections[section]:section==='memories'?['memory_query','memory_path']:[])].includes(key)))
    throw Error('Invalid or unknown agent settings input');
  if(args.memory_query!==undefined&&args.memory_path!==undefined)throw Error('Choose memory search or read');
  await assertCurrent();
  const agents=container.resolve<EmployeeManagementService>('EmployeeManagementService');
  const original=await agents.getAgent(employeeId,{skipProviderHydration:true});
  if(!original)throw Error('Agent unavailable');
  if(!write&&section==='memories'&&(args.memory_query!==undefined||args.memory_path!==undefined)){
    if(!sharedMemoryOwner)throw Error('Original memory account owner required');
    const backend=createCodexNativeMemoryBackend(createCodexMemoryAccountAuthority(storage));
    const controller=new AbortController();
    const result=await backend(args.memory_path===undefined?'search':'read',{version:1,query:args.memory_path===undefined?
      {queries:[args.memory_query],path:null,max_results:50,context_lines:2}:{path:args.memory_path,max_lines:1000,max_tokens:20000}},controller.signal);
    await assertCurrent();
    return {action,success:true,employeeId,status:'available',documents:[],sharedMemorySupported:true,shared:result};
  }
  if(write && section==='overview')throw Error('Agent overview is read-only');
  if(write) {
    const operations={name:'updateAgentName',prompt:'updateAgentSystemPrompt',approvals:'updateAgentApprovalSettings',skills:'updateAgentSkills',skill:'updateAgentSkill',memories:'updateAgentCodexMemory'} as const;
    const payload=section==='name'?{name:args.name,...(args.voice_gender===undefined?{}:{voiceGender:args.voice_gender})}:section==='prompt'?{systemPrompt:args.system_prompt}:
      section==='approvals'?{enableAutopilotByDefault:args.enable_autopilot_by_default,riskInstructions:args.risk_instructions}:
      section==='skills'?{text:args.text}:section==='memories'?{name:args.name,text:args.text,expectedText:args.expected_text}:
      {name:args.name,description:args.description,content:args.content,actions:args.actions};
    if(section==='hints')validateAgentHints(args.hints);
    else validateModelOperation(operations[section as keyof typeof operations],payload);
    await assertCurrent();
    if(section==='name')await agents.updateAgent(employeeId,{name:args.name.trim(),
      ...(args.voice_gender===undefined?{}:{providerSettings:normalizeEmployeeVoiceSettings({...original.providerSettings,voiceGender:args.voice_gender})})});
    else if(section==='prompt')await agents.updateAgent(employeeId,{systemPrompt:args.system_prompt});
    else if(section==='approvals')await agents.updateAgent(employeeId,{enableAutopilotByDefault:args.enable_autopilot_by_default,riskInstructions:args.risk_instructions});
    else if(section==='hints')await agents.updateAgent(employeeId,{hints:args.hints});
    else if(section==='skills') {
      if(args.text.trim())await writeAgentSkills(employeeId,args.text);else await clearAgentSkills(employeeId);
    } else if(section==='memories')await updateAgentCodexMemory(storage,employeeId,payload as any);
    else {
      const assigned=await listGlobalSkillsForAgent(employeeId);
      if(!assigned.some(skill=>skill.id===args.skill_id))throw Error('Assigned skill unavailable');
      await assertCurrent();
      if(!await updateGlobalSkill(args.skill_id,payload as any))throw Error('Skill unavailable');
    }
  }
  await assertCurrent();
  const agent=await agents.getAgent(employeeId,{skipProviderHydration:true});
  if(!agent)throw Error('Agent unavailable');
  let value:Record<string,unknown>;
  if(section==='overview')value={agent:{id:agent.id,name:agent.name,toolIds:agent.toolIds,systemPrompt:agent.systemPrompt??'',memoryEnabled:agent.memoryEnabled,providerSettings:agent.providerSettings,enableAutopilotByDefault:agent.enableAutopilotByDefault,riskInstructions:agent.riskInstructions}};
  else if(section==='name')value={name:agent.name,voiceGender:agent.providerSettings?.voiceGender};
  else if(section==='prompt')value={systemPrompt:agent.systemPrompt??''};
  else if(section==='approvals')value={settings:{enableAutopilotByDefault:agent.enableAutopilotByDefault===true,riskInstructions:agent.riskInstructions??''}};
  else if(section==='hints')value={hints:resolveAgentHints(agent.hints),defaults:DEFAULT_AGENT_HINTS};
  else if(section==='skills'||section==='skill'){
    const overview=await getAgentSkillsOverview({employeeId});
    value={skills:{...overview.stored,text:overview.stored?.text??'',globalSkills:overview.globalSkills}};
  } else value=agent.providerSettings?.chatProvider&&agent.providerSettings.chatProvider!=='codex'?
    {status:'unsupported',documents:[]}:await readAgentCodexMemories(storage,employeeId);
  await assertCurrent();
  if(write && section==='overview')throw Error('Agent overview is read-only');
  if(write) {
    if(section==='name'&&(value.name!==args.name.trim()||args.voice_gender!==undefined&&value.voiceGender!==args.voice_gender)||section==='prompt'&&value.systemPrompt!==args.system_prompt)
      throw Error('Saved settings could not be verified');
    if(section==='approvals'&&JSON.stringify(value.settings)!==JSON.stringify({enableAutopilotByDefault:args.enable_autopilot_by_default,riskInstructions:args.risk_instructions}))throw Error('Saved approval settings could not be verified');
    if(section==='hints'&&JSON.stringify(value.hints)!==JSON.stringify(resolveAgentHints(args.hints)))throw Error('Saved hints could not be verified');
    if(section==='skills'&&(value.skills as any).text!==args.text&&args.text.trim())throw Error('Saved skills could not be verified');
    if(section==='memories'){
      const actual=(value.documents as any[])?.find(document=>document.name===args.name);
      if(actual?.text!==args.text&&!(args.text.trim()===''&&!actual))throw Error('Saved memory could not be verified');
    }
  }
  return {action,success:true,employeeId,...value,...(section==='memories'?{sharedMemorySupported:sharedMemoryOwner}:{})};
}
