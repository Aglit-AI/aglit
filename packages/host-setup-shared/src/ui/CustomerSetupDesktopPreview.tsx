import {useEffect,useState} from 'react';
import {parseCustomerSetupPreview} from '../contracts/customer-setup-preview';
import type {CustomerLocalSetupBridge} from './customerSetupBridge';

export function CustomerSetupDesktopPreview({bridge,vmId}:{bridge:CustomerLocalSetupBridge|null;vmId?:string}) {
  const [image,setImage]=useState<string|null>(null);
  useEffect(()=>{
    setImage(null);
    if(!vmId||!bridge?.getDesktopPreview)return;
    let cancelled=false;let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try{
        if(!document.hidden){const value=await bridge.getDesktopPreview!();
          if(!cancelled&&value){const frame=parseCustomerSetupPreview(value);setImage(frame.image)}}
      }catch{if(!cancelled)setImage(null)}
      if(!cancelled)timer=setTimeout(()=>void poll(),1000);
    };
    void poll();return()=>{cancelled=true;clearTimeout(timer)};
  },[bridge,vmId]);
  if(!vmId||!bridge?.getDesktopPreview)return null;
  return <figure aria-label="Mini computer desktop" className="overflow-hidden rounded-xl border border-neutral-200 bg-neutral-950">
    {image?<img src={image} alt="Live desktop of your mini computer" className="block aspect-[4/3] w-full object-contain" draggable={false}/>
      :<div className="flex aspect-[4/3] items-center justify-center px-6 text-sm text-neutral-400" role="status">Waiting for your mini computer’s display…</div>}
  </figure>;
}
