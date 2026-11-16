import { createContext, useContext, useCallback } from 'react';
import type { ApiAgent } from '../../types/api';
import type { RuntimeApi, ToolInput, AgentHint } from '@aglit-ai/types';
import { p1_systemTools } from '../../generated/tool-client';

type Values=Omit<Extract<ToolInput<'p1_system'>,{action:'get_agent_settings'|'update_agent_settings'}>,'action'|'employee_id'|'section'>;
export type SharedMemoryMatch={path:string;match_line_number:number;content:string};
export type SharedMemoryResult={matches?:SharedMemoryMatch[];partial?:boolean;truncated?:boolean;path?:string;content?:string;start_line_number?:number};
export type AgentMemoryView=RuntimeApi.GetAgentCodexMemoriesOutput & {sharedMemorySupported?:boolean;shared?:SharedMemoryResult};
export const AgentSettingsDeviceContext = createContext<string | undefined>(undefined);
export const useAgentSettingsDeviceId = () => useContext(AgentSettingsDeviceContext);

type Responses={
  overview:{success:boolean;employeeId:string;agent:ApiAgent};
  name:{success:boolean;employeeId:string;name:string;voiceGender?:'female'|'male'};
  prompt:{success:boolean;employeeId:string;systemPrompt:string};
  approvals:{success:boolean;employeeId:string;settings:{enableAutopilotByDefault:boolean;riskInstructions:string}};
  hints:{success:boolean;employeeId:string;hints:AgentHint[];defaults:AgentHint[]};
  skills:RuntimeApi.GetAgentSkillOverviewOutput;
  skill:RuntimeApi.GetAgentSkillOverviewOutput;
  memories:AgentMemoryView;
};
export async function agentSettingsAction<S extends keyof Responses>(section:S,employeeId:string,values?:Values,deviceId?:string,readOnly=false):Promise<Responses[S]> {
  const result=await p1_systemTools.system(
    section==='hints' && values && !readOnly
      ? {action:'update_agent_hints',employee_id:employeeId,hints:values.hints!}
      : {action:values&&!readOnly?'update_agent_settings':'get_agent_settings',employee_id:employeeId,section,...values},
    values&&!readOnly?'Save agent settings':'Read agent settings',
    {employeeId,deviceId,persistExecution:!!values&&!readOnly});
  if(!result.success||result.isError||!result.data||(result.data as {employeeId?:string}).employeeId!==employeeId)throw Error(result.error||'Agent settings unavailable');
  return result.data as unknown as Responses[S];
}

/** Bind once to the dialog target; navigation cannot retarget a pending save. */
export function useAgentSettingsAction() {
  const deviceId = useAgentSettingsDeviceId();
  return useCallback(<S extends keyof Responses>(section:S,employeeId:string,values?:Values) => agentSettingsAction(section,employeeId,values,deviceId),[deviceId]);
}

/** Shared documents use the same canonical read action and selected device. */
export function useSharedMemoryAction() {
  const deviceId=useAgentSettingsDeviceId();
  return useCallback((employeeId:string,input:{memory_query?:string;memory_path?:string}) =>
    agentSettingsAction('memories',employeeId,input,deviceId,true),[deviceId]);
}
