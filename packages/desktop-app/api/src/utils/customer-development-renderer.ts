import type {Express,Request,Response} from 'express';
import {admittedCustomerDevelopmentSource} from '../../../electron/customer-development-control';
import {admittedWindowsDevelopmentSource} from '../../../electron/customer-windows-development-source';
import {isViteDevRuntimeAssetPath} from './vite-dev-proxy-paths';

/** Renderer composition only. API requests and native authorization stay with
 * the original guest; neither environment nor an HTTP request selects source. */
export function mountCustomerDevelopmentRenderer(app:Pick<Express,'use'>):
 ((req:Request,res:Response)=>Promise<void>)|undefined {
  const admitted=()=>process.platform==='darwin'?admittedCustomerDevelopmentSource():
    process.platform==='win32'?admittedWindowsDevelopmentSource():undefined;
  const original=admitted();if(!original)return;
  const current=()=>{if(admitted()!==original)throw Error('Original source renderer owner changed');original.assertCurrent();};
  const serve=async(req:Request,res:Response)=>{
    const cancellation=new AbortController(),abort=()=>cancellation.abort();
    req.once('aborted',abort);res.once('close',abort);
    const timer=setTimeout(abort,10000);
    try{
      current();
      // Fixed original guest loopback tunnel. Never forward SDK authorization,
      // cookies, arbitrary origins or a caller-selected upstream.
      const target=new URL('http://127.0.0.1:5174');
      const requested=new URL(req.originalUrl,'http://native-renderer.invalid');
      target.pathname=requested.pathname;target.search=requested.search;
      const response=await fetch(target,{method:req.method==='HEAD'?'HEAD':'GET',redirect:'error',headers:{accept:req.headers.accept??'*/*'},signal:cancellation.signal});
      if(!response.ok)throw Error('Original source renderer unavailable');
      const chunks:Buffer[]=[];let total=0;
      if(req.method!=='HEAD'&&response.body){for await(const chunk of response.body){total+=chunk.length;if(total>128*1024**2)throw Error('Bounded source renderer response required');chunks.push(Buffer.from(chunk));}}
      current();
      if(res.destroyed||res.writableEnded)return;
      res.status(response.status).set('Cache-Control','no-store');
      const contentType=response.headers.get('content-type');if(contentType)res.set('Content-Type',contentType);
      res.end(req.method==='HEAD'?undefined:Buffer.concat(chunks));
    }catch{
      if(!res.destroyed&&!res.writableEnded)res.status(503).type('text/plain').send('The original source renderer is unavailable. Keep the local Desktop Vite service running.');
    }finally{clearTimeout(timer);req.removeListener('aborted',abort);res.removeListener('close',abort);cancellation.abort();}
  };
  app.use((req,res,next)=>{
    if(!['GET','HEAD'].includes(req.method)||!(['/','/setup/local-employee','/remote-desktop-host'].includes(req.path)||isViteDevRuntimeAssetPath(req.path)))return next();
    void serve(req,res);
  });
  return serve;
}
