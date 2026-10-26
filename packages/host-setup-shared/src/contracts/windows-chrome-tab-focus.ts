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
