// The packaged gateway never emits application console payloads: upstream errors
// and session diagnostics can contain credentials or private account metadata.
for (const method of ['assert','debug','dir','dirxml','error','group','groupCollapsed','groupEnd','info','log','table','time','timeEnd','timeLog','trace','warn'] as const) {
  console[method] = () => {};
}
