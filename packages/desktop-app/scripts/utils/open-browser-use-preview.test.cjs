const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');

let Service;
test.before(async () => {
  const bundle = await esbuild.build({
    entryPoints: [path.resolve(__dirname, '../../api/src/services/core/open-browser-use-service.ts')],
    bundle: true, platform: 'node', format: 'cjs', target: 'node22', write: false,
    external: ['open-browser-use-sdk'],
    plugins: [{ name: 'preview-fixtures', setup(build) {
      build.onResolve({ filter: /^(\.\.\/\.\.\/utils\/(path-manager|browser-extension-runtime)|\.\/open-browser-use-worker)$/ }, args => ({ path: args.path, namespace: 'fixture' }));
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents:
        args.path.endsWith('path-manager') ? 'exports.PathManager={getUserDataPath:()=>"fixture"};' :
        args.path.endsWith('browser-extension-runtime') ? 'exports.browserExtensionRuntime=()=>({});' :
        'exports.OPEN_BROWSER_WORKER_SOURCE="";', loader: 'js' }));
    } }],
  });
  const module = { exports: {} };
  vm.runInNewContext(bundle.outputFiles[0].text, { module, exports: module.exports, Buffer, process, console,
    setTimeout, clearTimeout, require: name => name === 'open-browser-use-sdk' ? {} : require(name) });
  Service = module.exports.OpenBrowserUseService;
});

function fixture({ screenshotError, run } = {}) {
  const requests = [], audits = [];
  const png = Buffer.from([137,80,78,71,13,10,26,10,0,1]).toString('base64');
  const service = new Service({ onNativeCall: async call => { audits.push(call); } });
  const invocation = { id: 'invocation', employeeId: 'employee', sessionId: 'session', toolReason: 'Inspect tab',
    captureOnly: false, assertAdmitted: async () => {}, captures: new Map(), previewTabs: new Set(), previews: new Map() };
  const session = { closed: false, active: invocation, tabs: new Map([[7, { id:7, title:'Original tab' }]]),
    connection: { browser: { appId:'browser', appName:'Browser' } },
    queued:0, queue:Promise.resolve(), nativeQueue:Promise.resolve(),
    client: { request: async (method, params) => {
      requests.push({method, ...params});
      if (params?.method === 'Page.captureScreenshot') {
        if (screenshotError) throw new Error(screenshotError);
        return {data:png};
      }
      return {};
    } },
  };
  session.worker = { postMessage: () => {
    Promise.resolve().then(() => run?.(service,session,session.active)).then(() => session.active.resolve({content:[]}));
  } };
  service.sessions.set(JSON.stringify(['employee','session']),session);
  return { service, session, invocation, requests, audits };
}

for (const method of ['attach', 'executeCdp']) {
  test(`${method} timeout reaches the caller without replay or generic cleanup masking`, async () => {
    const f = fixture();
    let closed = 0, terminated = 0;
    f.session.client.close = () => { closed++; };
    f.session.client.request = async (nativeMethod) => {
      f.requests.push({method:nativeMethod});
      throw new Error('Request timed out');
    };
    f.session.worker.terminate = async () => { terminated++; };
    f.session.worker.postMessage = () => {
      void f.service.native(f.session, f.session.active, method,
        method === 'executeCdp' ? {target:{tabId:7},method:'Runtime.evaluate'} : {tabId:7}).catch(() => {});
    };
    await assert.rejects(
      f.service.execute('employee','session','read page','Read page',undefined,false,async()=>{}),
      error => error.message.includes(`Browser ${method}`) && error.message.includes('Request timed out') &&
        (method !== 'executeCdp' || error.message.includes('Runtime.evaluate')),
    );
    assert.deepEqual(f.requests.map(request => request.method), [method]);
    assert.equal(closed,1);
    assert.equal(terminated,1);
    assert.equal(f.session.closed,true);
    assert.equal(f.service.sessions.size,0);
    assert.equal(f.audits.length,1);
    assert.equal(f.audits[0].result.isError,true);
  });
}

test('audit failure reaches the caller and prevents the next native action', async () => {
  const f = fixture();
  f.service.options.onNativeCall = async () => { throw Error('Audit storage unavailable'); };
  f.session.client.close = () => {};
  f.session.worker.terminate = async () => {};
  f.session.worker.postMessage = () => {
    void f.service.native(f.session, f.session.active, 'attach', {tabId:7}).then(() => {
      throw Error('Native script continued after audit failure');
    }).catch(() => {});
  };
  await assert.rejects(
    f.service.execute('employee','session','read page','Read page',undefined,false,async()=>{}),
    /Browser attach audit failed: (?:Error: )?Audit storage unavailable/,
  );
  assert.deepEqual(f.requests.map(request => request.method), ['attach']);
  assert.equal(f.session.closed,true);
  assert.equal(f.service.sessions.size,0);
});

test('a returned CDP deadline preserves the worker for a later read without replay', async () => {
  const f = fixture();
  const worker = f.session.worker;
  let closed = 0, terminated = 0, calls = 0;
  f.session.client.close = () => { closed++; };
  worker.terminate = async () => { terminated++; };
  f.session.client.request = async method => {
    f.requests.push({method});
    if (++calls === 1) throw Error('Timed out after 10000ms waiting for CDP command.');
    return [];
  };
  worker.postMessage = () => {
    const invocation = f.session.active;
    const method = calls === 0 ? 'executeCdp' : 'getUserTabs';
    void f.service.native(f.session, invocation, method,
      method === 'executeCdp' ? {target:{tabId:7},method:'Runtime.evaluate'} : {}).then(() => {
        invocation.resolve({content:[{type:'text',text:'next read completed'}]});
      }).catch(error => invocation.resolve({isError:true,content:[{type:'text',text:error.message}]}));
  };
  try {
    const first = await f.service.execute('employee','session','slow read','Read page',undefined,false,async()=>{});
    assert.equal(first.result.isError,true);
    assert.match(first.result.content[0].text,/Timed out after 10000ms waiting for CDP command/);
    assert.equal(f.session.closed,false);
    assert.equal(f.service.sessions.size,1);
    assert.equal(f.session.worker,worker);
    const next = await f.service.execute('employee','session','inspect after timeout','Inspect page',undefined,false,async()=>{});
    assert.equal(next.result.isError,false);
    assert.equal(next.result.content[0].text,'next read completed');
    assert.deepEqual(f.requests.map(request=>request.method),['executeCdp','getUserTabs']);
    assert.equal(closed,0);
    assert.equal(terminated,0);
    assert.equal(f.audits[0].result.isError,true);
  } finally { clearTimeout(f.session.idle); }
});

test('tab.close captures and audits the exact last frame before destroying the target', async () => {
  const f = fixture();
  await f.service.dispatch(f.session,f.invocation,'closeTab',{tabId:7});
  assert.deepEqual(f.requests.map(r => r.method), ['attach','attach','Page.captureScreenshot','Page.close']);
  const capture = f.audits.find(a => a.result._meta?.['aglit/openAutomationCapture']);
  assert.equal(capture.target.tabId,'7');
  assert.equal(capture.result.content[0].type,'image');
  assert.equal(f.invocation.captures.size,1);
  assert.equal(f.invocation.previewTabs.size,0);
});

test('direct tab-scoped CDP close also retains its last frame', async () => {
  const f = fixture();
  await f.service.native(f.session,f.invocation,'executeCdp',{target:{tabId:7},method:'Page.close',commandParams:{}});
  assert.deepEqual(f.requests.map(r => r.method), ['attach','Page.captureScreenshot','Page.close']);
});

test('unsupported screenshots do not block an admitted close', async () => {
  const f = fixture({screenshotError:'Screenshot unsupported'});
  await f.service.dispatch(f.session,f.invocation,'closeTab',{tabId:7});
  assert.equal(f.requests.at(-1).method,'Page.close');
  assert.equal(f.invocation.captures.size,0);
});

test('revoked capture admission prevents close rather than bypassing cancellation', async () => {
  const f = fixture();
  f.invocation.assertAdmitted = async () => { throw Error('Revoked'); };
  await assert.rejects(f.service.dispatch(f.session,f.invocation,'closeTab',{tabId:7}),/Revoked/);
  assert.equal(f.requests.length,0);
});

test('a browser inspection cell automatically persists a frame without explicit capture code', async () => {
  const f = fixture({run: (service,session,invocation) => service.native(session,invocation,'executeCdp',{
    target:{tabId:7},method:'Runtime.evaluate',commandParams:{expression:'document.title'},
  })});
  try {
    const output = await f.service.execute('employee','session','inspect tab','Inspect tab',undefined,false,async()=>{});
    assert.equal(output.preview._meta['aglit/openAutomationCapture'].target.tabId,'7');
    assert.equal(output.result.content.length,0);
    assert.deepEqual(f.requests.map(r => r.method), ['Runtime.evaluate','attach','Page.captureScreenshot']);
    assert.equal(f.audits.filter(a => a.result.content[0].type === 'image').length,1);
  } finally { clearTimeout(f.session.idle); }
});

test('an explicit final screenshot is not duplicated by automatic readback', async () => {
  const f = fixture({run: (service,session,invocation) => service.native(session,invocation,'executeCdp',{
    target:{tabId:7},method:'Page.captureScreenshot',commandParams:{format:'png'},
  })});
  try {
    await f.service.execute('employee','session','capture tab','Capture tab',undefined,false,async()=>{});
    assert.equal(f.requests.length,1);
  } finally { clearTimeout(f.session.idle); }
});
