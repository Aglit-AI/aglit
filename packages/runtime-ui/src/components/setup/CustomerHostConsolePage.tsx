import { ExistingModelsLoginLink } from '../settings/ExistingModelsLoginLink';
import { useSessionHistoryStore } from '../../stores/sessionHistoryStore';
import { usePageStore } from '../../stores/pageStore';
import { CustomerMobileAgentSetup } from '../../../../host-setup-shared/src/ui/CustomerMobileAgentSetup';
import { reportStartupTiming } from '../../utils/startupTiming';
import { isMobileNativeRuntimeView, mobileNativeRuntimeBridge, mobileNativeRuntimeVoiceAvailable } from '../../api/private-native-runtime';
import {useAgentConfigStore} from '../../stores/agentConfigStore';
import {CustomerHostConnectionRecovery} from '../../../../host-setup-shared/src/ui/CustomerHostConnectionRecovery';
import type {CustomerHostConnectionState} from '../../../../host-setup-shared/src/contracts/customer-host-sdk';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {useEffect,useState,useRef,Suspense,lazy} from 'react';
import {CustomerSetupEntry} from '../../../../host-setup-shared/src/ui/CustomerSetupEntry';
import {getCustomerLocalSetupBridge} from '../../../../host-setup-shared/src/ui/customerSetupBridge';
import { privateNativeRuntimeBridge, readPrivateNativeRuntimeState, leavePrivateNativeRuntimeView, privateNativeRuntimeConfiguredAgent, subscribePrivateNativeRuntimeInvalidation } from '../../api/private-native-runtime';
import {NativeRuntimeAgentContext} from './CustomerHostAgentContext';
import {runtimeAPI} from '../../api/runtime-api';
import type {ApiAgent} from '../../types/api';
import {clearRemoteRuntimeWindowState} from '../../config/remote-runtime';
import {resolveInitialLocalView} from '../../config/app-startup-paths';
import productCopy from '../../../../types/src/product-copy.json';
import productIntro from '../../../../host-setup-shared/src/ui/product-intro-copy.json';
import '../../../../host-setup-shared/src/ui/product-introduction.css';

const EmployeeSettingsDialog=lazy(()=>import('../chat/dialog/EmployeeSettingsDialog').then(module=>({default:module.EmployeeSettingsDialog})));

let productImport: Promise<typeof import('../../App')> | undefined;
const loadProduct = () => productImport ??= (async()=>{
 const started=performance.now();
 const report=(stage:string)=>reportStartupTiming(`Mini computer UI import ${stage}`,started);
 const pending=setTimeout(()=>report('pending'),15000);
 try{const module=await import('../../App');report('ready');setTimeout(()=>report('task completed'),0);return module;}
 catch(error){productImport=undefined;report('failed');throw error;}
 finally{clearTimeout(pending);}
})();
const Product=lazy(loadProduct);
/** Public metadata-free entry. Local state is supplied only by the native bridge;
 * neither a URL nor this component authenticates any cloud/runtime request. */
export function NativeRuntimeConsolePage(){
 const setup=getCustomerLocalSetupBridge();const host=privateNativeRuntimeBridge();
 const initialView=resolveInitialLocalView(window.location.pathname);
 const agentSettingsOpen=useAgentConfigStore(state=>state.isOpen);
 const agentSettingsTarget=useAgentConfigStore(state=>state.target);
 const closeAgentSettings=useAgentConfigStore(state=>state.close);
 const [queryClient]=useState(()=>{
  const root=window as unknown as {__reactQueryClient?:QueryClient};
  const client=root.__reactQueryClient??new QueryClient({defaultOptions:{queries:{retry:1,staleTime:300000}}});
  root.__reactQueryClient=client;return client;
 });
 const [nativeAgent,setNativeAgent]=useState<ApiAgent|null>(null);
 const [connectionState,setConnectionState]=useState<CustomerHostConnectionState['state']>('unavailable');
 const [connecting,setConnecting]=useState(false);
 const [connectFailed,setConnectFailed]=useState(false);
 const [,setVoiceAvailable]=useState(false);
 const handledSettingsRequest=useRef(0);
 const requestedSettingsOpen=useRef(false);
 useEffect(()=>{
  const openRequestedSettings=()=>{
   const request=(window as Window & {__aglitAgentSettingsRequest?:number}).__aglitAgentSettingsRequest;
   if(!nativeAgent||connectionState!=='ready'||typeof request!=='number'||!Number.isSafeInteger(request)||request<=handledSettingsRequest.current)return;
   handledSettingsRequest.current=request;
   requestedSettingsOpen.current=true;
   useAgentConfigStore.getState().openForTarget({employeeId:nativeAgent.id,agentName:nativeAgent.name,initialAgentConfig:nativeAgent as unknown as Record<string,unknown>});
  };
  window.addEventListener('aglit-agent-settings-request',openRequestedSettings);
  openRequestedSettings();
  return()=>window.removeEventListener('aglit-agent-settings-request',openRequestedSettings);
 },[nativeAgent,connectionState]);
 useEffect(()=>{
  if(!requestedSettingsOpen.current||useAgentConfigStore.getState().isOpen)return;
  requestedSettingsOpen.current=false;
  // Return only native-requested Settings to its originating native surface.
  (window as Window & {ReactNativeWebView?:{postMessage(message:string):void}}).ReactNativeWebView?.postMessage(JSON.stringify({type:'mobileBackTapped'}));
 },[agentSettingsOpen]);


 const connect=()=>{
  if(!host?.connect||connecting)return;
  setConnecting(true);setConnectFailed(false);
  void host.connect().catch(()=>setConnectFailed(true)).finally(()=>setConnecting(false));
 };
 useEffect(()=>{
  let cancelled=false,wasReady=false,timer:ReturnType<typeof setTimeout>|undefined;
  const stopObserving=subscribePrivateNativeRuntimeInvalidation(()=>{
   if(cancelled)return;wasReady=false;
   queryClient.clear();
   useSessionHistoryStore.setState({summaries:[]});
   usePageStore.getState().setCurrentView('new-chat');
   setNativeAgent(null);setConnectionState('unavailable');
  });
  async function poll(){
   // The retained mobile document is an observer, not a background work owner.
   // Do not manufacture a disconnect while iOS suspends delivery to this page.
   if(mobileNativeRuntimeBridge()===host&&(document.visibilityState==='hidden'||['inactive','background'].includes((window as Window & {__AGLIT_MOBILE_APP_STATE__?:string}).__AGLIT_MOBILE_APP_STATE__??'active'))){
    if(!cancelled)timer=setTimeout(()=>void poll(),2000);return;
   }
   const started=performance.now();
   try{const state=host?await readPrivateNativeRuntimeState():'unavailable';if(cancelled)return;
    setVoiceAvailable(mobileNativeRuntimeVoiceAvailable()===true);
    if(state==='ready'&&!wasReady){
     reportStartupTiming('Mini computer native capability ready',started);
     // Load the shared renderer alongside metadata, after native capability admission.
     void loadProduct().catch(()=>{});
     clearRemoteRuntimeWindowState();
     const employeeId=await privateNativeRuntimeConfiguredAgent();
     const agent=await runtimeAPI.getAgent(employeeId);
     if(cancelled)return;
     if(!agent||agent.id!==employeeId)throw Error('Original mini computer employee unavailable');
     setNativeAgent(agent);
     reportStartupTiming('Mini computer metadata ready',started);
    }else if(state!=='ready')setNativeAgent(null);
    wasReady=state==='ready';setConnectionState(state);
   }catch{if(!cancelled){
    // A transport timeout cannot revoke the same still-admitted mobile scope.
    // Invalid state/account changes already invalidate it and clear wasReady.
    if(!(wasReady&&mobileNativeRuntimeBridge()===host&&isMobileNativeRuntimeView())){
     wasReady=false;leavePrivateNativeRuntimeView();setNativeAgent(null);setConnectionState('unavailable');
    }
   }}
   if(!cancelled)timer=setTimeout(()=>void poll(),2000);
  }
  if(host)void poll();
  return()=>{cancelled=true;stopObserving();if(timer)clearTimeout(timer);leavePrivateNativeRuntimeView();};
 },[host]);
 if(!host&&!setup)return <main className="mx-auto min-h-screen max-w-xl space-y-4 bg-white px-6 py-16 text-neutral-950">
  <h1 className="text-3xl font-semibold">{productCopy.headline}</h1>
  <p className="text-neutral-600">{productIntro.description}</p>
  <p className="text-neutral-600">Open this page in the Aglit app to set up a mini computer. You can get started without signing in.</p>
  <a className="inline-block rounded-lg bg-neutral-950 px-4 py-2 text-white" href="https://aglit.ai/">Download Aglit</a>
  <a className="ml-4 text-neutral-700 underline" href="/">Open Console</a>
 </main>;
 // Keep the same settings dialog available for its native stopped-VM controls.
 // The guest App remains unmounted and runtime authorization remains revoked.
 if(connectionState==='setup'&&mobileNativeRuntimeBridge()?.setup)return <CustomerMobileAgentSetup adapter={mobileNativeRuntimeBridge()!.setup!} existingModelsLogin={<ExistingModelsLoginLink />}/>;
 if(connectionState==='setup'&&setup&&agentSettingsOpen&&agentSettingsTarget)return <QueryClientProvider client={queryClient}>
  <Suspense fallback={<div className="flex min-h-screen items-center justify-center"><div className="aglit-remote-loading-mark" aria-label="Loading Aglit" /></div>}><EmployeeSettingsDialog isOpen localVmSettingsOnly onClose={closeAgentSettings}
   employeeId={agentSettingsTarget.employeeId} agentName={agentSettingsTarget.agentName??undefined}/></Suspense>
 </QueryClientProvider>;
 if(connectionState==='setup'&&setup)return <CustomerSetupEntry/>;
 if(connectionState!=='ready'||!nativeAgent)return <CustomerHostConnectionRecovery disconnected={connectionState==='disconnected'} connecting={connecting} connectFailed={connectFailed} onConnect={host?.connect?connect:undefined}/>;
 return <QueryClientProvider client={queryClient}><NativeRuntimeAgentContext.Provider value={nativeAgent}>
   <Suspense fallback={null}><Product initialView={initialView==='local-employee-setup'?'new-chat':initialView??'new-chat'}/></Suspense>
 </NativeRuntimeAgentContext.Provider></QueryClientProvider>;
}

/** Retained for existing desktop host entry imports. */
export const CustomerHostConsolePage = NativeRuntimeConsolePage;
