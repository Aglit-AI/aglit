import { container } from 'tsyringe';
import { AgentManagementService } from '../agent/agent-management-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readAgentCodexMemories, updateAgentCodexMemory } from './codex-memory-view';
import { getAgentSkillsOverview } from '../skills/skills-service';
import { clearAgentSkills, writeAgentSkills } from '../agent/agent-skills-storage';
import { listGlobalSkillsForAgent, updateGlobalSkill } from '../skills/global-skills-service';
import { validateModelOperation } from '../../routers/model-connections-router';

const sections: Record<string,string[]> = {
  name:['name'], prompt:['system_prompt'], approvals:['enable_autopilot_by_default','risk_instructions'],
  skills:['text'], skill:['skill_id','name','description','content','actions'],
  memories:['name','text','expected_text'],
};
export async function agentSettings(storage:FileStorageManager,args:Record<string,any>,assertCurrent:()=>Promise<unknown>) {
  const {action,agent_id:agentId,section} = args;
  const write=action==='update_agent_settings';
  if (!['get_agent_settings','update_agent_settings'].includes(action) || !sections[section] ||
      typeof agentId!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(agentId) ||
      Object.keys(args).some(key=>!['action','agent_id','section','x_aglit_ai_tool_reason','x_aglit_ai_risk_score','x_aglit_ai_approval_request','x_aglit_ai_tool_approval_image',...(write?sections[section]:[])].includes(key)))
    throw Error('Invalid or unknown agent settings input');
  await assertCurrent();
  const agents=container.resolve(AgentManagementService);
  const original=await agents.getAgent(agentId,{skipProviderHydration:true});
  if(!original)throw Error('Agent unavailable');
  if(write) {
    const operations={name:'updateAgentName',prompt:'updateAgentSystemPrompt',approvals:'updateAgentApprovalSettings',skills:'updateAgentSkills',skill:'updateAgentSkill',memories:'updateAgentCodexMemory'} as const;
    const payload=section==='name'?{name:args.name}:section==='prompt'?{systemPrompt:args.system_prompt}:
      section==='approvals'?{enableAutopilotByDefault:args.enable_autopilot_by_default,riskInstructions:args.risk_instructions}:
      section==='skills'?{text:args.text}:section==='memories'?{name:args.name,text:args.text,expectedText:args.expected_text}:
      {name:args.name,description:args.description,content:args.content,actions:args.actions};
    validateModelOperation(operations[section as keyof typeof operations],payload);
    await assertCurrent();
    if(section==='name')await agents.updateAgent(agentId,{name:args.name.trim()});
    else if(section==='prompt')await agents.updateAgent(agentId,{systemPrompt:args.system_prompt});
    else if(section==='approvals')await agents.updateAgent(agentId,{enableAutopilotByDefault:args.enable_autopilot_by_default,riskInstructions:args.risk_instructions});
    else if(section==='skills') {
      if(args.text.trim())await writeAgentSkills(agentId,args.text);else await clearAgentSkills(agentId);
    } else if(section==='memories')await updateAgentCodexMemory(storage,agentId,payload as any);
    else {
      const assigned=await listGlobalSkillsForAgent(agentId);
      if(!assigned.some(skill=>skill.id===args.skill_id))throw Error('Assigned skill unavailable');
      await assertCurrent();
      if(!await updateGlobalSkill(args.skill_id,payload as any))throw Error('Skill unavailable');
    }
  }
  await assertCurrent();
  const agent=await agents.getAgent(agentId,{skipProviderHydration:true});
  if(!agent)throw Error('Agent unavailable');
  let value:Record<string,unknown>;
  if(section==='name')value={name:agent.name};
  else if(section==='prompt')value={systemPrompt:agent.systemPrompt??''};
  else if(section==='approvals')value={settings:{enableAutopilotByDefault:agent.enableAutopilotByDefault===true,riskInstructions:agent.riskInstructions??''}};
  else if(section==='skills'||section==='skill'){
    const overview=await getAgentSkillsOverview({agentId});
    value={skills:{...overview.stored,text:overview.stored?.text??'',globalSkills:overview.globalSkills}};
  } else value=agent.providerSettings?.chatProvider&&agent.providerSettings.chatProvider!=='codex'?
    {status:'unsupported',documents:[]}:await readAgentCodexMemories(storage,agentId);
  await assertCurrent();
  if(write) {
    if(section==='name'&&value.name!==args.name.trim()||section==='prompt'&&value.systemPrompt!==args.system_prompt)
      throw Error('Saved settings could not be verified');
    if(section==='approvals'&&JSON.stringify(value.settings)!==JSON.stringify({enableAutopilotByDefault:args.enable_autopilot_by_default,riskInstructions:args.risk_instructions}))throw Error('Saved approval settings could not be verified');
    if(section==='skills'&&(value.skills as any).text!==args.text&&args.text.trim())throw Error('Saved skills could not be verified');
    if(section==='memories'){
      const actual=(value.documents as any[])?.find(document=>document.name===args.name);
      if(actual?.text!==args.text&&!(args.text.trim()===''&&!actual))throw Error('Saved memory could not be verified');
    }
  }
  return {action,success:true,agentId,...value};
}
