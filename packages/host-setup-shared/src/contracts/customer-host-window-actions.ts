/** Closed native presentation requests. They carry no VM, credential or arbitrary path. */
export function customerHostWindowArguments(argv:readonly string[]):{resources:boolean;diagnostics:boolean} {
  const flags=['--aglit-open-vm-resources','--aglit-capture-stream-diagnostics'];
  const selected=argv.filter(value=>flags.some(flag=>value.startsWith(flag)));
  if(selected.length>1||selected.some(value=>!flags.includes(value)))throw Error('One exact native Host window action required');
  return {resources:selected[0]===flags[0],diagnostics:selected[0]===flags[1]};
}
