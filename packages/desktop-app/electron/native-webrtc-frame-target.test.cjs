const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require('typescript');

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exportsObject = {};
vm.runInNewContext(compile(fs.readFileSync(path.join(__dirname, 'native-webrtc-frame-target.ts'), 'utf8')),
  { exports: exportsObject });
const validate = exportsObject.assertNativeWebRtcFrameTarget;
const payload = { sessionId: 'rtc', chatSessionId: 'chat', employeeId: 'employee', streamId: 'display-1',
  streamType: 'desktop', displayId: 1, registeredDeviceId: 'laptop', primaryLaptopDeviceId: 'laptop' };
const rtc = { sessionId: 'rtc', chatSessionId: 'chat', employeeId: 'employee', streamId: 'display-1',
  target: { streamType: 'desktop', displayId: 1, registeredDeviceId: 'laptop', primaryLaptopDeviceId: 'laptop' } };
validate(payload, rtc, 'laptop');
for (const key of ['sessionId', 'chatSessionId', 'employeeId', 'streamId', 'registeredDeviceId',
  'primaryLaptopDeviceId', 'streamType', 'displayId', 'windowId', 'appId', 'captureSpeakerAudio']) {
  assert.throws(() => validate({ ...payload, [key]: key === 'displayId' ? 2 : key === 'captureSpeakerAudio' ? true : 'other' }, rtc, 'laptop'), key);
}
assert.throws(() => validate(payload, null, 'laptop'), 'deleted session');
assert.throws(() => validate(payload, rtc, 'other-laptop'), 'foreign device');
assert.throws(() => validate(payload, {...rtc, employeeId: undefined}, 'laptop'), 'missing owner');
for (const id of [0, -1, NaN, 1.5]) {
  assert.throws(() => validate({...payload, displayId: id}, {...rtc, target: {...rtc.target, displayId: id}}, 'laptop'));
}
const appTarget = { streamType: 'app', windowId: 'window:5520:0', appId: 'com.example.app' };
validate({ ...payload, displayId: undefined, ...appTarget },
  { ...rtc, target: {...rtc.target, displayId: undefined, ...appTarget}}, 'laptop');
assert.throws(() => validate({ ...payload, displayId: undefined, ...appTarget, windowId: '' },
  { ...rtc, target: {...rtc.target, displayId: undefined, ...appTarget, windowId: ''}}, 'laptop'));

function method(file, name) {
  const text = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  let found;
  function visit(node) {
    if (ts.isMethodDeclaration(node) && node.name.getText(sf) === name) found = node.getText(sf);
    ts.forEachChild(node, visit);
  }
  visit(sf); assert.ok(found, name);
  return vm.runInNewContext(compile('({' + found + '})'), {
    process: {platform: 'darwin', env: {AGLIT_LOCAL_GUEST: '1'}},
    PathManager: {isDevMode: () => true}, verboseLog() {}, console,
  })[name];
}
(async () => {
  const file = path.join(__dirname, '../api/src/services/core/window/window-recording-service.ts');
  const calls = [];
  const receiver = {
    isElectronContext: true,
    resolveWindowCaptureDimensions: () => ({width:1280,height:720}),
    captureWindowScreenshotViaScreenCaptureKitToBuffer: async () => {calls.push('native-window'); return Buffer.from('native');},
    captureDisplayScreenshotViaScreenCaptureKitToBuffer: async () => {calls.push('native-display'); return Buffer.from('native');},
    captureWindowScreenshotViaDesktopCapturerToBuffer: async () => {calls.push('electron-window'); return Buffer.from('electron');},
    captureDisplayScreenshotViaDesktopCapturerToBuffer: async () => {calls.push('electron-display'); return Buffer.from('electron');},
  };
  const windowCapture = method(file, 'captureWindowScreenshotBuffer');
  const displayCapture = method(file, 'captureDisplayScreenshotBuffer');
  await windowCapture.call(receiver, {id:'5520'}, {nativeOwnerOnly:true});
  await displayCapture.call(receiver, 1, {nativeOwnerOnly:true});
  assert.deepEqual(calls, ['native-window','native-display'], 'Dev/local guest cannot use Electron for native-only capture');
  receiver.captureDisplayScreenshotViaScreenCaptureKitToBuffer = async () => {throw Error('grant revoked');};
  await assert.rejects(displayCapture.call(receiver, 1, {nativeOwnerOnly:true}), /grant revoked/);
  assert.deepEqual(calls, ['native-window','native-display'], 'denial cannot fall back to Electron');
  await windowCapture.call(receiver, {id:'5520'}, {});
  assert.equal(calls.at(-1), 'electron-window', 'unrelated Dev capture path preserved');
  const hostFile = path.join(__dirname, '../../runtime-ui/src/components/chat/RemoteDesktopWebRtcHost.tsx');
  const hostSource = fs.readFileSync(hostFile, 'utf8');
  const hostAst = ts.createSourceFile(hostFile, hostSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let captureExpression;
  function visitHost(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(hostAst) === 'createIpcFrameWebRtcMediaStream')
      captureExpression = node.initializer.getText(hostAst);
    ts.forEachChild(node, visitHost);
  }
  visitHost(hostAst); assert.ok(captureExpression);
  const sent = [];
  let stopped = false;
  const stream = {getVideoTracks: () => [{contentHint:''}]};
  const createCapture = vm.runInNewContext(compile('(' + captureExpression + ')'), {
    isIpcFrameWebRtcFallbackEnabled: () => true, usesMacScreenControlCapture: () => true,
    canUseCanvasMediaCapture: () => true, DESKTOP_WEBRTC_IPC_FRAME_FALLBACK_FPS: 8,
    document: {createElement: () => ({width:0, height:0,
      getContext: () => ({fillRect(){},drawImage(){}}), captureStream: () => stream})},
    window: {electronAPI: {invoke: async (channel, target) => {
      if (channel === 'remote-desktop:webrtc-capture-capabilities')
        return {success:true,screenControlCaptureBridgeVersion:1};
      sent.push({channel,target});
      return sent.length === 1 ? {success:true, dataBase64:'frame'} : {success:false,error:'session revoked'};
    }}, setTimeout: () => {throw Error('revoked capture must stop immediately');}},
    loadImageFromDataUrl: async () => ({naturalWidth:1280,naturalHeight:720}),
    stopMediaStreamTracks: s => {assert.equal(s, stream); stopped = true;},
    Date, console: {warn(){}},
  });
  const capture = await createCapture({...payload, webrtcSessionId: payload.sessionId});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent[0].channel, 'remote-desktop:webrtc-capture-frame');
  for (const key of ['sessionId','chatSessionId','employeeId','streamId','registeredDeviceId','primaryLaptopDeviceId','displayId'])
    assert.equal(sent[0].target[key], payload[key], key);
  assert.equal(stopped, true, 'revoked native capture stops its video track');
  capture.cleanup();
  console.log('PASS renderer exact IPC scope and revoked-capture cleanup');
  console.log('PASS native WebRTC frame admission: owner/session/chat/device/target mismatch, deletion, exact window, invalid display; native-only Dev/local-guest routing and denied-grant no fallback');
})().catch(error => {console.error(error); process.exitCode=1;});
