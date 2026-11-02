import { useEffect, useMemo, useState } from 'react';
import { RuntimeApiEndpoint, PROVIDER_MODELS, getProviderModels, providerDisplayLabel, type Provider } from '@aglit-ai/types';
import { GlassSelectMenu } from '../shared/GlassSelectMenu';
import { CustomerSetupModelSelect } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';
import { getRuntimeAPI } from '../../api/runtime-api';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';

type Catalog = { models: { id:string; name:string; provider:string }[]; defaultModel:string|null };
interface Props {
  agentId:string;provider:Provider|null;model:string;onChange(provider:Provider,model:string):void;
  disabled?:boolean;appearance?:'light'|'dark';onValidityChange?(valid:boolean):void;
  useModelProxy?:boolean;onModelProxyChange?(enabled:boolean):void;
}
export function ProviderModelSelector({agentId,provider,model,onChange,disabled=false,appearance='dark',onValidityChange,
  useModelProxy=false,onModelProxyChange}:Props) {
  const deviceId=useRemoteScopeStore(state=>state.deviceId),epoch=useRemoteScopeStore(state=>state.cacheEpoch);
  const [attempt,setAttempt]=useState(0),[failure,setFailure]=useState<string|null>(null);
  const scope=JSON.stringify([agentId,deviceId,epoch,attempt,useModelProxy]);
  const [result,setResult]=useState<{scope:string;catalog:Catalog|null;proxyingEnabled:boolean;supportsProxySelection:boolean}|null>(null);
  const loaded=result?.scope===scope,catalog=loaded?result.catalog:null;
  useEffect(()=>{
    const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),15000);setFailure(null);
    void getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_MODEL_CATALOG,{input:{agentId,...(result?.supportsProxySelection?{useModelProxy}:{})},cache:'no-store',transport:'http',signal:controller.signal})
      .then(value=>{if(!value?.success||value.catalog&&(!Array.isArray(value.catalog.models)||value.catalog.models.length>512))throw Error('Invalid catalog');
        if(!controller.signal.aborted){setResult({scope,catalog:value.catalog,proxyingEnabled:value.proxyingEnabled===true,supportsProxySelection:typeof value.proxyingEnabled==='boolean'});
          if(provider==='aglit'&&value.settings.provider&&value.settings.provider!=='aglit')onChange(value.settings.provider as Provider,value.settings.model??'');}})
      .catch(()=>{if(!controller.signal.aborted)setFailure(scope);}).finally(()=>clearTimeout(timeout));
    return()=>{controller.abort();clearTimeout(timeout)};
  },[agentId,scope,useModelProxy]);
  const providerOptions=useMemo(()=>!loaded?[]:catalog
    ?[...new Set(catalog.models.map(value=>value.provider))].filter(value=>value!=='aglit').map(value=>({value:value as Provider,label:providerDisplayLabel(value as Provider)}))
    :(Object.keys(PROVIDER_MODELS) as Provider[]).filter(value=>!['aglit','mock'].includes(value)).map(value=>({value,label:providerDisplayLabel(value)})),[catalog,loaded]);
  const modelOptions=useMemo(()=>!loaded?[]:(catalog?catalog.models.filter(value=>value.provider===provider):getProviderModels(provider))
    .map(value=>({value:value.id,label:value.name??value.id})),[catalog,loaded,provider]);
  const valid=Boolean(loaded&&failure!==scope&&providerOptions.some(value=>value.value===provider)&&modelOptions.some(value=>value.value===model));
  useEffect(()=>{onValidityChange?.(valid)},[valid,onValidityChange]);
  const changeProvider=(next:Provider)=>{
    const models=catalog?catalog.models.filter(value=>value.provider===next):getProviderModels(next);
    onChange(next,models.some(value=>value.id===model)?model:models.find(value=>value.id===catalog?.defaultModel)?.id??models[0]?.id??'');
  };
  return <div className="space-y-4">
    <label className="block space-y-1.5"><span className={`text-xs font-medium ${appearance==='light'?'text-neutral-600':'text-slate-300'}`}>Provider</span>
      <GlassSelectMenu value={provider} options={providerOptions} onChange={changeProvider} disabled={disabled||!loaded} ariaLabel="AI provider" placeholder="Select a provider"
        buttonClassName={`w-full text-xs ${appearance==='light'?'!border-neutral-200 !bg-none !bg-white !text-neutral-950':''}`} />
    </label>
    {appearance==='light'?<CustomerSetupModelSelect value={model} disabled={disabled||!loaded||!provider||!modelOptions.length}
      onChange={next=>provider&&onChange(provider,next)}><option value="" disabled>Select a model</option>{modelOptions.map(value=><option key={value.value} value={value.value}>{value.label}</option>)}</CustomerSetupModelSelect>
      :<label className="block space-y-1.5"><span className="text-xs font-medium text-slate-300">Model</span><GlassSelectMenu value={model||null} options={modelOptions}
        onChange={next=>provider&&onChange(provider,next)} disabled={disabled||!loaded||!provider||!modelOptions.length} ariaLabel="AI model" placeholder="Select a model" buttonClassName="w-full text-xs" /></label>}
    {onModelProxyChange&&(result?.proxyingEnabled||useModelProxy)&&<label className="flex items-center gap-2 text-sm">
      <input type="checkbox" role="switch" checked={useModelProxy} disabled={disabled||(!result?.proxyingEnabled&&!useModelProxy)} onChange={event=>onModelProxyChange(event.target.checked)} />Use model proxy
    </label>}
    {!loaded&&failure!==scope&&<p role="status" className="text-xs text-neutral-500">Checking available models…</p>}
    {failure===scope&&<p role="alert" className="text-xs text-red-700">Couldn’t load models. Check Model proxying in user settings. <button type="button" className="underline" onClick={()=>setAttempt(value=>value+1)}>Try again</button></p>}
    {loaded&&!modelOptions.length&&<p role="status" className="text-xs text-neutral-500">Connect this provider in user settings to choose a model.</p>}
  </div>;
}
