import {useCallback,useEffect,useRef,useState} from 'react';
import {TailscaleIcon} from '../../../../shared-ui/src/components/TailscaleIcon';
import {Loader2} from 'lucide-react';
import {useAuth} from '../../hooks/useAuth';
import {browserAccountServerController} from '../../config/browserAccountServer';
import {p1_systemTools} from '../../generated/tool-client';
import type {AccountServerAction,AccountServerProvider} from '../../../../host-setup-shared/src/account-server/controller';
type State={origin?:string;custom?:boolean;user?:{email:string}|null;pending?:boolean;error?:string|null;providers?:AccountServerProvider[];authorizationUrl?:string;userCode?:string;restartRequired?:boolean;billingEnabled?:boolean};
type Props = { providerId?: string; onCustomChange?: (custom: boolean) => void; onBillingChange?: (enabled: boolean) => void; signedIn?: boolean; signInRequest?: number; loginOnly?: boolean; onSignedIn?: (email: string) => void; serverOrigin?: string };
export function AccountServerSettings(props: Props = {}) {
 const mobile = typeof window !== 'undefined' && ((window as any).__AGLIT_MOBILE_CLIENT__ === true || (window as any).aglitNativeRuntime?.kind === 'mobile');
 const customMobileOrigin = mobile && (window as any).__AGLIT_NATIVE_ACCOUNT_ORIGIN__;
 useEffect(() => {
   if (!mobile || props.loginOnly) return;
   props.onCustomChange?.(Boolean(customMobileOrigin));
 }, [mobile, customMobileOrigin, props.loginOnly, props.onCustomChange]);
 if (mobile && !props.loginOnly) return <section aria-label="Account server" className="rounded-xl border border-neutral-200 bg-white p-4 text-neutral-900">
  <h3 className="text-sm font-semibold">Account server</h3>
  {(window as any).__AGLIT_PHONE_ACCOUNT_SETTINGS__ === true ? <button type="button" className="mt-2 min-h-11 rounded-lg border px-3 text-sm" onClick={() => (window as any).ReactNativeWebView?.postMessage(JSON.stringify({type:'mobileOpenAccountSettings'}))}>Manage account and privacy</button> : <p className="mt-1 text-xs text-neutral-600">To change the server, sign out and choose Account server on the app’s sign-in screen.</p>}
  {typeof (window as any).__AGLIT_MOBILE_APP_BUILD__ === 'string' ? <p className="mt-2 break-all text-xs text-neutral-600">{(window as any).__AGLIT_MOBILE_APP_BUILD__}</p> : null}
 </section>;
 return <AccountServerConnection {...props} />;
}
function AccountServerConnection({onCustomChange,onBillingChange,signedIn,signInRequest=0,loginOnly=false,onSignedIn,serverOrigin,providerId}: Props) {
 const {isAuthenticated,checkAuth}=useAuth();const authenticated=useRef(signedIn??isAuthenticated);authenticated.current=signedIn??isAuthenticated;
 const native=typeof window!=='undefined'&&Boolean((window as any).electronAPI?.invoke||(window as any).__AGLIT_BROWSER_NATIVE_SCOPE__||(window as any).__AGLIT_MOBILE_CLIENT__);
 const [state,setState]=useState<State|null>(null),[candidate,setCandidate]=useState<State|null>(null),[busy,setBusy]=useState<string|null>(null),[error,setError]=useState<string|null>(null),[notice,setNotice]=useState<string|null>(null);
 const browser=useRef<ReturnType<typeof browserAccountServerController>|null>(null);
 if(!native&&!browser.current)browser.current=browserAccountServerController(()=>authenticated.current);
 const run=useCallback(async(args:AccountServerAction):Promise<State>=>{
  if(!native)return await browser.current!.run(args) as State;
  const desktop=(window as any).electronAPI;if(desktop?.accountServer)return await desktop.accountServer(args) as State;
  const bridge=(window as any).aglitNativeRuntime;if(bridge?.accountServer)return await bridge.accountServer(args) as State;
  if((window as any).__AGLIT_MOBILE_CLIENT__ === true)throw Error('Use the mobile app’s sign-in screen to connect to this server.');
  const result=await p1_systemTools.system(args,'Manage the account server selected by the user');
  if(!result.success)throw Error(result.error||'Account server settings are unavailable in this app version.');
  return result.data as State;
 },[native]);
 useEffect(()=>{let live=true;void run({action:'get_account_server'}).then(async value=>{if(!live)return;if(loginOnly&&(!value.custom||value.origin!==(serverOrigin??window.location.origin)))value=await run({action:'set_account_server',server_url:serverOrigin??window.location.origin});if(!live)return;setState(value);if(value.user)onSignedIn?.(value.user.email);onCustomChange?.(Boolean(value.custom));onBillingChange?.(value.billingEnabled??!value.custom);if(value.custom&&value.origin)void run({action:'inspect_account_server',server_url:value.origin}).then(found=>{if(live){setCandidate(found);onBillingChange?.(found.billingEnabled??false);}}).catch(e=>{if(live)setError(e instanceof Error?e.message:'Could not load sign-in options.');});}).catch(e=>{if(live)setError(e.message);});return()=>{live=false;};},[run,onCustomChange,onBillingChange,loginOnly,onSignedIn,serverOrigin]);
 useEffect(()=>{if(!state?.pending)return;let live=true;const timer=setInterval(()=>{void run({action:'get_account_server'}).then(value=>{if(!live)return;setState(value);if(!value.pending&&value.user){setNotice('Signed in to your company server.');void checkAuth();onSignedIn?.(value.user.email);}if(value.error)setError(value.error);}).catch(e=>{if(live)setError(e.message);});},1500);return()=>{live=false;clearInterval(timer);};},[state?.pending,run,checkAuth,onSignedIn]);
 useEffect(()=>{
  if(!state?.custom||state.pending)return;
  let live=true;const origin=state.origin;
  const refresh=()=>{if(document.visibilityState==='hidden')return;void run({action:'get_account_server'}).then(value=>{if(live&&value.origin===origin)setState(value);}).catch(()=>{});};
  window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh);
  return()=>{live=false;window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh);};
 },[run,state?.origin,Boolean(state?.user),state?.pending]);
 const signIn=async(provider:AccountServerProvider)=>{setBusy(provider.id);setError(null);let popup:Window|null=null;try{if(!native){popup=window.open('about:blank','_blank');if(!popup)throw Error('Allow the sign-in window, then try again.');popup.opener=null;}const result=await run({action:'sign_in_account_server',provider_id:provider.id});if(popup&&result.authorizationUrl)popup.location.replace(result.authorizationUrl);setState(old=>({...old,pending:true,userCode:result.userCode}));setNotice('Complete sign-in in your browser, then return to Aglit.');}catch(e){popup?.close();setError(e instanceof Error?e.message:'Could not start company sign-in.');}finally{setBusy(null);}};
 if(loginOnly || (signInRequest > 0 && state?.custom && !state.user))return <div className="space-y-3">
  {!candidate&&!error?<p role="status" className="text-sm text-neutral-500">Loading sign-in options…</p>:null}
  {candidate?.providers?.filter(provider=>provider.protocol==='oidc'&&(!providerId||provider.id===providerId)).map(provider=><button key={provider.id} type="button" onClick={()=>void signIn(provider)} disabled={Boolean(busy)||state?.pending||state?.restartRequired} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-4 py-2.5 text-sm font-semibold text-neutral-950 transition hover:bg-neutral-50 disabled:opacity-60">{provider.id==='tailscale'?<TailscaleIcon/>:provider.iconUrl?<img src={provider.iconUrl} alt="" referrerPolicy="no-referrer" className="h-4 w-4"/>:null}{busy===provider.id||state?.pending?<Loader2 size={14} className="animate-spin"/>:null}Continue with {provider.displayName}</button>)}
  {notice?<p role="status" className="text-sm text-neutral-600">{notice}</p>:null}
  {state?.pending&&state.userCode?<p role="status" className="text-sm text-neutral-600">If the sign-in page asks for a code, enter <strong className="font-mono text-neutral-950">{state.userCode}</strong>.</p>:null}
  {error?<p role="alert" className="text-sm text-red-700">{error}</p>:null}
 </div>;
 return <section aria-label="Account server" className="rounded-xl border border-neutral-200 bg-white p-4 text-neutral-900">
  <h3 className="text-sm font-semibold">Account server</h3>
  <p className="mt-1 break-all text-xs text-neutral-600">{state?.origin ?? (error ? 'Server unavailable' : 'Loading server…')}</p>
  {state?.user && <p className="mt-2 text-xs">Signed in as {state.user.email}</p>}
  {error && <p role="alert" className="mt-2 text-xs">{error}</p>}
 </section>;
}
