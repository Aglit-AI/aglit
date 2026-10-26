/** Routing observations only; callers must independently authorize native control. */
export type WindowsChromeTabFocusPlan = {
  position:number; count:number;
  bounds:{left:number;top:number;width:number;height:number};
};
export function parseWindowsChromeTabFocusPlan(value:unknown):WindowsChromeTabFocusPlan{
  const v=value as WindowsChromeTabFocusPlan;
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='bounds,count,position'||
    !Number.isSafeInteger(v.count)||v.count<1||v.count>4096||!Number.isSafeInteger(v.position)||v.position<1||v.position>v.count||
    !v.bounds||typeof v.bounds!=='object'||Array.isArray(v.bounds)||Object.keys(v.bounds).sort().join(',')!=='height,left,top,width'||
    !Object.values(v.bounds).every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=65536)||v.bounds.width<64||v.bounds.height<64)
    throw Error('Closed native Chrome focus observations required');
  return {position:v.position,count:v.count,bounds:{...v.bounds}};
}

export type WindowsNativeChromeWindow = { id:number; pid:number };
export type WindowsChromeTabFocusRequest =
  {operation:'locate';plan:WindowsChromeTabFocusPlan} |
  {operation:'select';plan:WindowsChromeTabFocusPlan;nativeWindow:WindowsNativeChromeWindow};
/** A native observation selects a window; it never grants control. */
export function parseWindowsChromeTabFocusRequest(value:unknown):WindowsChromeTabFocusRequest{
  const v=value as WindowsChromeTabFocusRequest;
  if(!v||typeof v!=='object'||Array.isArray(v)||
    (v.operation!=='locate'&&v.operation!=='select')||
    Object.keys(v).sort().join(',')!==(v.operation==='locate'?'operation,plan':'nativeWindow,operation,plan'))
    throw Error('Closed native Chrome focus request required');
  const plan=parseWindowsChromeTabFocusPlan(v.plan);
  if(v.operation==='locate')return {operation:'locate',plan};
  const w=v.nativeWindow;
  if(!w||typeof w!=='object'||Array.isArray(w)||Object.keys(w).sort().join(',')!=='id,pid'||
    !Number.isSafeInteger(w.id)||w.id<=0||!Number.isSafeInteger(w.pid)||w.pid<=0||w.pid>0xffffffff)
    throw Error('Original native Chrome window observation required');
  return {operation:'select',plan,nativeWindow:{id:w.id,pid:w.pid}};
}
