import { createContext, useContext, useCallback } from 'react';
import type { ApiAgent } from '../../types/api';
import type { RuntimeApi, ToolInput } from '@aglit-ai/types';
import { p1_systemTools } from '../../generated/tool-client';

type Values=Omit<Extract<ToolInput<'p1_system'>,{action:'get_agent_settings'|'update_agent_settings'}>,'action'|'employee_id'|'section'>;
export const AgentSettingsDeviceContext = createContext<string | undefined>(undefined);
export const useAgentSettingsDeviceId = () => useContext(AgentSettingsDeviceContext);

type Responses={
  overview:{success:boolean;employeeId:string;agent:ApiAgent};
  name:{success:boolean;employeeId:string;name:string;voiceGender?:'feminine'|'masculine'};
  prompt:{success:boolean;employeeId:string;systemPrompt:string};
  approvals:{success:boolean;employeeId:string;settings:{enableAutopilotByDefault:boolean;riskInstructions:string}};
  skills:RuntimeApi.GetAgentSkillOverviewOutput;
  skill:RuntimeApi.GetAgentSkillOverviewOutput;
  memories:RuntimeApi.GetAgentCodexMemoriesOutput;
};
export async function agentSettingsAction<S extends keyof Responses>(section:S,employeeId:string,values?:Values,deviceId?:string):Promise<Responses[S]> {
  const result=await p1_systemTools.system(
    {action:values?'update_agent_settings':'get_agent_settings',employee_id:employeeId,section,...values},
    values?'Save agent settings':'Read agent settings',
    {employeeId,deviceId,persistExecution:!!values});
  if(!result.success||result.isError||!result.data||(result.data as {employeeId?:string}).employeeId!==employeeId)throw Error(result.error||'Agent settings unavailable');
  return result.data as unknown as Responses[S];
}

/** Bind once to the dialog target; navigation cannot retarget a pending save. */
export function useAgentSettingsAction() {
  const deviceId = useAgentSettingsDeviceId();
  return useCallback(<S extends keyof Responses>(section:S,employeeId:string,values?:Values) => agentSettingsAction(section,employeeId,values,deviceId),[deviceId]);
}
