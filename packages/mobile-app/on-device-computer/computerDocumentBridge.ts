import type { MobileComputersBridge } from '../../host-setup-shared/src/contracts/mobile-computers';
import { parseMobileComputerPageInput, parseMobileComputerSelection, parseMobileRemoteEmployeeSelection } from '../../host-setup-shared/src/contracts/mobile-computers';
import { isTrustedMobileWebUrl } from '../utils/mobileWebViewSecurity';

export type NativeMobileComputersBridge = Omit<MobileComputersBridge, 'create'> & { create?(originUrl?: string): Promise<void> };

/** Separate from runtime transport: selecting a local employee never redirects
 * an existing remote computer's API requests to the phone. */
export function createComputerDocumentBridge(options: {
  origin: string; token: string; computers: NativeMobileComputersBridge; notificationsVisible?(): boolean; current(): boolean; send(script: string): void;
}) {
  let document: string | null = null, generation = 0;
  const pending = new Set<string>();
  // Installation identity only; native admission still requires the pinned origin and token.
  const installationId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  const initialLocalEmployee = options.computers.initialLocalEmployee;
  const initialLocalProperty = initialLocalEmployee ? `,initialLocalEmployee:Object.freeze(${JSON.stringify({ id: initialLocalEmployee.id, name: initialLocalEmployee.name }).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')})` : '';
  const notificationProperty = options.computers.notificationAction && options.computers.notificationDevices && options.notificationsVisible
    ? ",notificationHistoryVersion:1,notificationScope:installationId,notificationDevices:()=>call('notificationDevices'),notificationAction:input=>call('notificationAction',input)" : '';
  const otherListProperty = options.computers.listOther ? ",listOther:input=>call('listOther',input)" : '';
  const script = `(() => {
    if(window!==window.top||location.origin!==${JSON.stringify(options.origin)})return;
    const installationId=${JSON.stringify(installationId)};
    if(window.__aglitMobileComputersBootstrap?.(${JSON.stringify(options.token)},installationId))return;
    const token=${JSON.stringify(options.token)},documentId=Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');let sequence=0,alive=true;const pending=new Map(),queued=[];
    window.__aglitMobileComputersInvalidate?.();
    window.__aglitMobileComputersInvalidate=()=>{alive=false;for(const item of pending.values()){clearTimeout(item.timer);item.reject(new Error('Mobile account changed'));}pending.clear();for(const item of queued)item.reject(new Error('Mobile account changed'));queued.length=0;};
    function post(id,method,payload){window.ReactNativeWebView.postMessage(JSON.stringify({type:'aglit-mobile-computers',version:1,token,document:documentId,id,method,...(payload===undefined?{}:{payload})}));}
    // Android may reset native document admission on an in-document history change.
    // Reassert this installed document with the same account token before each call.
    // Native admits at most eight concurrent calls. Apply backpressure here so
    // parallel folder inventories cannot silently exceed that unchanged bound.
    function pump(){while(alive&&pending.size<4&&queued.length){const item=queued.shift(),timer=setTimeout(()=>{pending.delete(item.id);item.reject(new Error('Computer request timed out'));pump();},60000);pending.set(item.id,{resolve:item.resolve,reject:item.reject,timer});post('bootstrap','hello');post(item.id,item.method,item.payload);}}
    function call(method,payload){return new Promise((resolve,reject)=>{if(!alive){reject(new Error('Mobile account changed'));return;}if(pending.size+queued.length>=256){reject(new Error('Too many queued computer requests'));return;}queued.push({id:'computer-'+(++sequence),method,payload,resolve,reject});pump();});}
    window.__aglitMobileComputersReceive=frame=>{if(!alive||frame.token!==token||frame.document!==documentId)return;const item=pending.get(frame.id);if(!item)return;pending.delete(frame.id);clearTimeout(item.timer);if(frame.error)item.reject(Object.assign(new Error(frame.error),{status:frame.status}));else item.resolve(frame.result);pump();};
    Object.defineProperty(window,'aglitMobileComputers',{configurable:true,value:Object.freeze({version:1,kind:'mobile-computers',list:input=>call('list',input)${options.computers.syncStorage ? ",syncStorage:input=>call('syncStorage',input)" : ''}${options.computers.create ? ",create:()=>call('create',location.href)" : ''}${options.computers.delete ? ",delete:input=>call('delete',input)" : ''},select:input=>call('select',input)${options.computers.signIn ? ",signIn:()=>call('signIn')" : ''}${options.computers.edit ? ",edit:input=>call('edit',input)" : ''}${options.computers.editRemote ? ",editRemote:input=>call('editRemote',input)" : ''}${options.computers.listRemote && options.computers.selectRemote ? ",listRemote:input=>call('listRemote',input),selectRemote:input=>call('selectRemote',input)" : ''}})});
    window.__aglitMobileComputersBootstrap=(candidate,id)=>{if(!alive||candidate!==token||id!==installationId)return false;post('bootstrap','hello');return true;};
    ${initialLocalProperty || otherListProperty || notificationProperty ? `Object.defineProperty(window,'aglitMobileComputers',{configurable:true,value:Object.freeze({...window.aglitMobileComputers${initialLocalProperty}${otherListProperty}${notificationProperty}})});` : ''}
    post('bootstrap','hello');
    window.dispatchEvent(new Event('aglit-mobile-computers-changed'));
  })();true;`;
  return {
    script,
    reset() { generation++; document = null; pending.clear(); },
    async handle(event: { nativeEvent: { url: string; data: string } }): Promise<boolean> {
      let frame: Record<string, unknown>;
      try { frame = JSON.parse(event.nativeEvent.data); } catch { return false; }
      if (!frame || frame.type !== 'aglit-mobile-computers') return false;
      try {
        if (!options.current() || new URL(event.nativeEvent.url).origin !== options.origin || event.nativeEvent.data.length > 65536 || Array.isArray(frame) ||
            Object.keys(frame).some(key => !['type', 'version', 'token', 'document', 'id', 'method', 'payload'].includes(key)) || frame.version !== 1 || frame.token !== options.token ||
            typeof frame.document !== 'string' || !/^[a-f0-9]{32}$/.test(frame.document) || typeof frame.id !== 'string' || !/^(bootstrap|computer-[0-9]{1,12})$/.test(frame.id)) return true;
        if (frame.method === 'hello') {
          if (frame.id === 'bootstrap' && frame.payload === undefined && document !== frame.document) {
            generation++;
            pending.clear();
            document = frame.document;
          }
          return true;
        }
        if (frame.document !== document || pending.has(frame.id) || pending.size >= 8) return true;
        const epoch = generation, id = frame.id, target = document;
        pending.add(id);
        const active = () => options.current() && generation === epoch && document === target && pending.has(id);
        let result: unknown, error: string | undefined, status: number | undefined;
        const notification = frame.method === 'notificationDevices' || frame.method === 'notificationAction';
        try {
          if (notification && !options.notificationsVisible?.())
            throw Object.assign(new Error('Notification view is hidden'), { status: 408 });
          if (frame.method === 'notificationDevices' && frame.payload === undefined && options.computers.notificationDevices)
            result = await options.computers.notificationDevices();
          else if (frame.method === 'notificationAction' && options.computers.notificationAction)
            result = await options.computers.notificationAction(frame.payload);
          else if (frame.method === 'syncStorage' && options.computers.syncStorage) result = await options.computers.syncStorage(frame.payload);
          else if (frame.method === 'create' && options.computers.create) {
            const route = frame.payload ?? event.nativeEvent.url;
            if (typeof route !== 'string' || !isTrustedMobileWebUrl(route, options.origin)) throw new Error('Invalid employee setup return page');
            result = await options.computers.create(route);
          }
          else if (frame.method === 'delete' && options.computers.delete) result = await options.computers.delete(parseMobileComputerSelection(frame.payload));
          else if (frame.method === 'signIn' && frame.payload === undefined && options.computers.signIn) result = await options.computers.signIn();
          else if (frame.method === 'listRemote' && options.computers.listRemote) {
            const input = frame.payload as { includeConnectionWarnings?: unknown } | undefined;
            if (input === undefined) result = await options.computers.listRemote();
            else if (input && Object.keys(input).join(',') === 'includeConnectionWarnings' && input.includeConnectionWarnings === true) {
              result = await options.computers.listRemote({ includeConnectionWarnings: true });
            } else throw new Error('Closed remote employee list required');
          }
          else if (frame.method === 'editRemote' && options.computers.editRemote) result = await options.computers.editRemote(parseMobileRemoteEmployeeSelection(frame.payload));
          else if (frame.method === 'selectRemote' && options.computers.selectRemote) result = await options.computers.selectRemote(parseMobileRemoteEmployeeSelection(frame.payload));
          else if (frame.method === 'list') result = await options.computers.list(parseMobileComputerPageInput(frame.payload));
          else if (frame.method === 'listOther' && options.computers.listOther) result = await options.computers.listOther(parseMobileComputerPageInput(frame.payload));
          else if (frame.method === 'edit' && options.computers.edit) result = await options.computers.edit(parseMobileComputerSelection(frame.payload));
          else if (frame.method === 'select') result = await options.computers.select(parseMobileComputerSelection(frame.payload));
          else throw new Error('Closed computer operation required');
        } catch (failure) {
          if (notification) {
            const code = (failure as { status?: unknown })?.status;
            status = typeof code === 'number' && Number.isInteger(code) && code >= 400 && code <= 599 ? code : 503;
            error = 'Notification request failed';
          } else error = failure instanceof Error ? failure.message.slice(0, 512) : 'Computer operation failed';
        }
        if (active()) {
          const message = JSON.stringify({ token: options.token, document: target, id, result: result ?? null, ...(error ? { error, status } : {}) }).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
          options.send(`window.__aglitMobileComputersReceive?.(${message});true;`);
        }
        if (generation === epoch && document === target) pending.delete(id);
      } catch { /* Invalid document capabilities have no side effects. */ }
      return true;
    },
  };
}
