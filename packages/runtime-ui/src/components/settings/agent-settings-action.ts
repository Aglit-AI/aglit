import type { RuntimeApi, ToolInput } from '@aglit-ai/types';
import { executeTool } from '../../hooks/useToolsAPI';

type Values=Omit<Extract<ToolInput<'p1_system'>,{action:'get_agent_settings'|'update_agent_settings'}>,'action'|'agent_id'|'section'>;
type Responses={
  name:{success:boolean;agentId:string;name:string};
  prompt:{success:boolean;agentId:string;systemPrompt:string};
  approvals:{success:boolean;agentId:string;settings:{enableAutopilotByDefault:boolean;riskInstructions:string}};
  skills:RuntimeApi.GetAgentSkillOverviewOutput;
  skill:RuntimeApi.GetAgentSkillOverviewOutput;
  memories:RuntimeApi.GetAgentCodexMemoriesOutput;
};
export async function agentSettingsAction<S extends keyof Responses>(section:S,agentId:string,values?:Values):Promise<Responses[S]> {
  const result=await executeTool({toolName:'p1_system',agentId,persistExecution:false,
    args:{action:values?'update_agent_settings':'get_agent_settings',agent_id:agentId,section,...values},
    x_aglit_ai_tool_reason:values?'Save agent settings':'Read agent settings'});
  if(!result.success||result.isError||!result.data)throw Error(result.error||'Agent settings unavailable');
  return result.data as unknown as Responses[S];
}
