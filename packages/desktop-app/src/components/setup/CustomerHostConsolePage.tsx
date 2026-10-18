import {useAgentConfigStore} from '../../stores/agentConfigStore';
import {AgentMemoryDialog} from '../chat/dialog/AgentMemoryDialog';
import {VmDisplayVisibilityContext} from '../chat/live-stream/VmDisplayVisibilityContext';
import {CustomerHostConnectionRecovery} from '../../../../host-setup-shared/src/ui/CustomerHostConnectionRecovery';
import type {CustomerHostConnectionState} from '../../../../host-setup-shared/src/contracts/customer-host-sdk';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {useCallback,useEffect,useMemo,useRef,useState,Suspense,lazy} from 'react';
import {CustomerSetupEntry} from '../../../../host-setup-shared/src/ui/CustomerSetupEntry';
import {getCustomerLocalSetupBridge} from '../../../../host-setup-shared/src/ui/customerSetupBridge';
import {customerHostBridge,readCustomerHostConnectionState,leaveCustomerHostGuestView} from '../../api/customer-host-transport';
import {clearRemoteRuntimeWindowState} from '../../config/remote-runtime';

const Product=lazy(()=>import('../../App'));
/** Public metadata-free entry. Local state is supplied only by the native bridge;
 * neither a URL nor this component authenticates any cloud/runtime request. */
export function CustomerHostConsolePage(){
 const setup=getCustomerLocalSetupBridge();const host=customerHostBridge();
 const agentSettingsOpen=useAgentConfigStore(state=>state.isOpen);
 const agentSettingsTarget=useAgentConfigStore(state=>state.target);
 const closeAgentSettings=useAgentConfigStore(state=>state.close);
 const [showVmDisplay,setShowVmDisplay]=useState(false);
 const displayVisible=useRef(false);
 const isDisplayVisible=useCallback(()=>displayVisible.current,[]);
 const changeDisplay=useCallback((visible:boolean)=>{displayVisible.current=visible;setShowVmDisplay(visible);},[]);
 const display=useMemo(()=>({visible:showVmDisplay,isVisible:isDisplayVisible,setVisible:changeDisplay}),[showVmDisplay,isDisplayVisible,changeDisplay]);
 const [queryClient]=useState(()=>{
  const root=window as unknown as {__reactQueryClient?:QueryClient};
  const client=root.__reactQueryClient??new QueryClient({defaultOptions:{queries:{retry:1,staleTime:300000}}});
  root.__reactQueryClient=client;return client;
 });
 const [connectionState,setConnectionState]=useState<CustomerHostConnectionState['state']>('unavailable');
 useEffect(()=>{
  let cancelled=false,wasReady=false,timer:ReturnType<typeof setTimeout>|undefined;
  async function poll(){
   try{const state=host?await readCustomerHostConnectionState():'unavailable';if(cancelled){leaveCustomerHostGuestView();return;}
    if(state==='ready'&&!wasReady)clearRemoteRuntimeWindowState();wasReady=state==='ready';setConnectionState(state);
   }catch{if(!cancelled){wasReady=false;leaveCustomerHostGuestView();setConnectionState('unavailable');}}
   if(!cancelled)timer=setTimeout(()=>void poll(),2000);
  }
  if(host)void poll();
  return()=>{cancelled=true;if(timer)clearTimeout(timer);leaveCustomerHostGuestView();};
 },[host]);
 if(!host&&!setup)return <main className="mx-auto min-h-screen max-w-xl space-y-4 bg-white px-6 py-16 text-neutral-950">
  <h1 className="text-3xl font-semibold">Set up your mini computer</h1>
  <p className="text-neutral-600">Open this page in the Aglit app to set up a mini computer. You can get started without signing in.</p>
  <a className="inline-block rounded-lg bg-neutral-950 px-4 py-2 text-white" href="https://aglit.ai/">Download Aglit</a>
  <a className="ml-4 text-neutral-700 underline" href="/">Open Console</a>
 </main>;
 // Keep the same settings dialog available for its native stopped-VM controls.
 // The guest App remains unmounted and runtime authorization remains revoked.
 if(connectionState==='setup'&&setup&&agentSettingsOpen&&agentSettingsTarget)return <QueryClientProvider client={queryClient}>
  <AgentMemoryDialog isOpen localVmSettingsOnly onClose={closeAgentSettings}
   agentId={agentSettingsTarget.agentId} agentName={agentSettingsTarget.agentName??undefined}/>
 </QueryClientProvider>;
 if(connectionState==='setup'&&setup)return <CustomerSetupEntry/>;
 if(connectionState!=='ready')return <CustomerHostConnectionRecovery/>;
 return <QueryClientProvider client={queryClient}>
  <VmDisplayVisibilityContext.Provider value={display}>
   <Suspense fallback={<div role="status" className="flex min-h-screen items-center justify-center bg-white text-neutral-950">Opening your mini computer…</div>}><Product initialView="new-chat"/></Suspense>
  </VmDisplayVisibilityContext.Provider>
 </QueryClientProvider>;
}
