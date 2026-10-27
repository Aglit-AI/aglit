type FocusPort = (tabId: number) => Promise<{success:boolean;error?:string;targetUnavailable?:boolean}>;
const key=Symbol.for('aglit.native-chrome-focus');
const state=globalThis as typeof globalThis & Record<symbol,FocusPort|undefined>;

/** Installed by the native app, never by a renderer or a claimed device ID.
 * Registry/profile authorization must precede dispatch to this held port. */
export function registerNativeChromeFocus(port:FocusPort):()=>void {
  if(state[key])throw Error('Original native Chrome focus owner already exists');
  state[key]=port;
  return()=>{if(state[key]===port)delete state[key];};
}
export async function focusNativeChromeTab(tabId:number){
  if(!Number.isSafeInteger(tabId)||tabId<=0)throw Error('Exact native tab required');
  const port=state[key];
  if(!port)return{success:false,error:'The native Chrome focus bridge is unavailable.'};
  return port(tabId);
}
