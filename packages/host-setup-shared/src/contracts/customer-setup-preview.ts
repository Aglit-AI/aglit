/** Owner-scoped, read-only native VM display. No URL or guest credential crosses IPC. */
export type CustomerSetupPreview = Readonly<{kind:'aglit-mac-store-preview-v1';pid:number;image:string|null}>;
export function parseCustomerSetupPreview(value:unknown):CustomerSetupPreview {
  const v=value as CustomerSetupPreview;
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='image,kind,pid'||
    v.kind!=='aglit-mac-store-preview-v1'||!Number.isSafeInteger(v.pid)||v.pid<2||
    !(v.image===null||typeof v.image==='string'&&v.image.length<=1400000&&/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(v.image)))
    throw Error('Native mini computer preview unavailable');
  return Object.freeze({...v});
}
