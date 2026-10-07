const path = require('node:path');
const esbuild = require('esbuild');
const { test, expect } = require('@playwright/test');

// Real browser promises/events and mounted React. Execute the production composer,
// recorder, generated iOS bridge, native message handler and recovery helpers.
// Only platform/media/network/store and unrelated UI boundaries are substituted.
const desktop = path.resolve(__dirname, '../../..');
const mobile = path.resolve(desktop, '../../mobile-app');
const entry = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {NewChatComposer} from '${__dirname}/NewChatComposer.tsx';
import {buildMobileWebViewBridgeScript} from '${mobile}/hooks/useMobileWebViewBridgeScript.ts';
import {useMobileChatWebViewBridge} from '${mobile}/hooks/useMobileChatWebViewBridge.ts';
window.result={reloads:0, mounts:0, unmounts:0, media:0, stops:0, messages:[], toasts:[], auth:[]};
const r=window.result;
window.addEventListener('remoteSessionAuthRequired',e=>r.auth.push(e.detail));
window.addEventListener('unhandledrejection',e=>{r.unhandled=(r.unhandled||0)+1;e.preventDefault()});
class Socket {
 static OPEN=1; static CONNECTING=0;
 constructor(){this.readyState=0;window.socket=this;queueMicrotask(()=>{this.readyState=1;this.onopen?.()})}
 send(){} close(){this.readyState=3}
}
window.WebSocket=Socket;
Object.defineProperty(navigator,'mediaDevices',{value:{enumerateDevices:async()=>[],getUserMedia:async()=>{
 r.media++;if(window.scenario==='denied')throw new DOMException('Permission denied','NotAllowedError');
 if(window.scenario==='unavailable')throw new DOMException('No input','NotFoundError');
 const track={label:'fake',getSettings:()=>({}),stop:()=>r.stops++};
 return {getTracks:()=>[track],getAudioTracks:()=>[track]};
}}});
window.AudioContext=class {constructor(){this.destination={}} close(){return Promise.resolve()}
 createAnalyser(){return {fftSize:256,getByteTimeDomainData:d=>d.fill(128)}}
 createMediaStreamSource(){return {connect(){}}} createScriptProcessor(){return {connect(){}}}
};
function MountedComposer(){React.useEffect(()=>{r.mounts++;return()=>r.unmounts++},[]);
 return React.createElement(NewChatComposer,{agentId:'agent',agentDisplayName:'Agent',attachmentSessionId:'draft',draft:'',
 onDraftChange(){},onSubmit(){},onStartVoice(){},launchingText:false,launchingVoice:false,initializingSession:false,canSend:false})}
function App(){
 const [key,setKey]=React.useState(0);
 const runtime=React.useMemo(()=>new Proxy({logAppEvent(){},resetRemoteAccessCredentials(){},activeRemoteDeviceIdRef:{current:'device'}},
 {get:(o,k)=>k in o?o[k]:{current:null}}),[]);
 const ref=React.useRef({injectJavaScript:script=>window.eval(script)});
 const {handleWebViewMessage}=useMobileChatWebViewBridge({runtime,webViewRef:ref,renderedChatTargetKey:'device/agent',
 mountedChatTarget:{deviceId:'device',agentId:'agent'},requestMicrophonePermission:async()=>true,
 setChatReady(){},setWebViewReloadKey:fn=>{r.reloads++;setKey(fn)},syncRemoteSessionMapForActiveDevice(){}});
 window.ReactNativeWebView={postMessage:value=>{const m=JSON.parse(value);r.messages.push(m);void handleWebViewMessage({nativeEvent:{data:value}})}};
 React.useEffect(()=>{
  window.eval(buildMobileWebViewBridgeScript({surfaceMode:'chat',remoteDeviceId:'device',
   parseCompositeAgentId:agentId=>({agentId}),remoteSessionCookieResetKey:0}));
  if(window.hydrated)void handleWebViewMessage({nativeEvent:{data:JSON.stringify({type:'webViewDocumentState',hasMainDebug:true})}});
 },[]);
 return React.createElement(MountedComposer,{key});
}
createRoot(document.getElementById('root')).render(React.createElement(App));
`;
const boundary = `
export const Platform={OS:'ios'},AppState={currentState:'active'},MobileVoiceSessionModule=null;
export const NativeEventEmitter=class{};
export const MOBILE_REMOTE_ROUTE_CHANGED_MESSAGE_TYPE='route',REMOTE_ROUTE_CHANGED_EVENT='route';
export const inferSigningAlgorithm=()=>null;
export const runtimeAPI={isRemote:()=>true,isUserRemoteContext:()=>false,getStreamUrl:()=> 'https://example.test/voice/ws',
 signSecurityUrl:async u=>u,ensureRemoteSessionEncryptionReady:async()=>({ready:true,e2eEnabled:false})};
export const getRemoteSessionClientId=()=>null,getRemoteSessionToken=()=>null,getAccessTokenFromCookie=()=>null;
export const useProviderSettingsStore=fn=>fn({});
export const useToast=()=>({error:message=>window.result.toasts.push(message)});
const state=new Proxy({attachments:{}},{get:(o,k)=>k in o?o[k]:()=>{}});
export const normalizePendingAttachments=()=>[],useAttachmentStore=fn=>fn(state),useAnywhereAccessStore=fn=>fn(state);
export const useMobileActiveSessionsStore={getState:()=>state};
export const upsertMobileCachedConversation=()=>{},reconcileNotificationChatTargetForSession=()=>null;
export const resolveTargetDeviceId=()=> 'device',deliverMobileEmployeeRouteTarget=()=>false;
export const arrayBufferToBase64=()=>'',decideRemoteSessionRepair=()=>({}),isRemoteSessionSetupRequiredReason=()=>true;
export const setItemAsync=async()=>{},deleteItemAsync=async()=>{},getItemAsync=async()=>null;
export const getPermissionsAsync=async()=>({granted:false}),scheduleNotificationAsync=async()=>null;
export const PastedContentInput=()=>null,ChatAttachmentControls=()=>null,NewChatAttachmentChip=()=>null;
export const buildAttachmentFromFile=()=>null,dataTransferHasFiles=()=>false,formatFileSize=()=>'',
 getFilesFromFileList=()=>[],resolveAttachmentPreview=()=>null,shouldShowNewChatSpeakAction=()=>true;
`;
let bundle;
test.beforeAll(async () => {
  const real = new Map([
    [
      '@/hooks/useAudioRecorder',
      path.join(desktop, 'hooks/useAudioRecorder.ts'),
    ],
    [
      '../voice/VoiceWaveButton',
      path.join(desktop, 'components/chat/voice/VoiceWaveButton.tsx'),
    ],
  ]);
  const realFiles = new Set([
    'NewChatComposer.tsx',
    'useAudioRecorder.ts',
    'VoiceWaveButton.tsx',
    'useMobileChatWebViewBridge.ts',
    'useMobileWebViewBridgeScript.ts',
    'mobileInjectedJavaScript.ts',
    'mobileWebViewRuntimeRecovery.ts',
    'mobileRemoteSessionAuthEvents.ts',
  ]);
  const build = await esbuild.build({
    stdin: { contents: entry, resolveDir: __dirname, loader: 'jsx' },
    bundle: true,
    write: false,
    platform: 'browser',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    nodePaths: require.resolve.paths('react'),
    plugins: [
      {
        name: 'platform-boundaries',
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) => {
            if (
              args.path === 'react' ||
              args.path.startsWith('react-dom') ||
              args.path.startsWith('react/') ||
              args.path === 'lucide-react'
            )
              return;
            if (args.importer.includes('node_modules')) return;
            if (real.has(args.path)) return { path: real.get(args.path) };
            const resolved = path.isAbsolute(args.path)
              ? args.path
              : path.resolve(args.resolveDir, args.path + '.ts');
            if (realFiles.has(path.basename(resolved)))
              return { path: resolved };
            return { path: 'boundary', namespace: 'boundary' };
          });
          b.onLoad({ filter: /.*/, namespace: 'boundary' }, () => ({
            contents: boundary,
            loader: 'js',
          }));
        },
      },
    ],
  });
  bundle = build.outputFiles[0].text;
});

for (const hydrated of [false, true])
  for (const scenario of ['denied', 'unavailable']) {
    test(`Speak ${scenario}, hydration acknowledged=${hydrated}: report once without rejection or remount`, async ({
      page,
    }) => {
      await page.route('**/*', (route) =>
        route.request().resourceType() === 'document'
          ? route.fulfill({
              body: '<div id="root"></div>',
              contentType: 'text/html',
            })
          : route.abort()
      );
      await page.goto('https://example.test/');
      await page.evaluate(
        ({ scenario, hydrated }) =>
          Object.assign(window, { scenario, hydrated }),
        { scenario, hydrated }
      );
      await page.addScriptTag({ content: bundle });
      await page.getByRole('button', { name: 'Speak', exact: true }).click();
      await expect.poll(() => page.evaluate(() => window.result.media)).toBe(1);
      await page.waitForTimeout(150);
      const r = await page.evaluate(() => window.result);
      console.log(
        JSON.stringify({
          scenario,
          hydrated,
          media: r.media,
          unhandled: r.unhandled || 0,
          forwarded: r.messages.filter(
            (m) => m.type === 'webViewUnhandledRejection'
          ).length,
          reloads: r.reloads,
          mounts: r.mounts,
          unmounts: r.unmounts,
          toasts: r.toasts,
        })
      );
      expect(r.toasts).toEqual([
        scenario === 'denied'
          ? 'Microphone permission denied'
          : 'No microphone found',
      ]);
      expect(r.unhandled || 0).toBe(0);
      expect(
        r.messages.filter((m) => m.type === 'webViewUnhandledRejection')
      ).toEqual([]);
      expect(r.reloads).toBe(0);
      expect(r.mounts).toBe(1);
      expect(r.unmounts).toBe(0);
      await expect(
        page.getByRole('button', { name: 'Speak', exact: true })
      ).toBeEnabled();
      await page.evaluate(() => {
        window.scenario = 'success';
      });
      await page.getByRole('button', { name: 'Speak', exact: true }).click();
      await expect(
        page.getByRole('button', { name: 'Cancel listening', exact: true })
      ).toBeVisible();
      await page
        .getByRole('button', { name: 'Cancel listening', exact: true })
        .click();
      await expect(
        page.getByRole('button', { name: 'Speak', exact: true })
      ).toBeEnabled();
      expect(
        await page.evaluate(() => ({
          media: window.result.media,
          stops: window.result.stops,
          reloads: window.result.reloads,
        }))
      ).toEqual({ media: 2, stops: 1, reloads: 0 });
    });
  }
test('actual 4401 close cleans capture and forwards auth reason without runtime-error reload', async ({
  page,
}) => {
  await page.route('**/*', (route) =>
    route.request().resourceType() === 'document'
      ? route.fulfill({
          body: '<div id="root"></div>',
          contentType: 'text/html',
        })
      : route.abort()
  );
  await page.goto('https://example.test/');
  await page.addScriptTag({ content: bundle });
  await page.getByRole('button', { name: 'Speak', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Cancel listening', exact: true })
  ).toBeVisible();
  await page.evaluate(() => {
    window.socket.readyState = 3;
    window.socket.onclose({ code: 4401 });
  });
  await expect(
    page.getByRole('button', { name: 'Speak', exact: true })
  ).toBeVisible();
  const r = await page.evaluate(() => window.result);
  expect(r.auth).toEqual([
    { source: 'audio-recorder', reason: 'no_encryption_key' },
  ]);
  expect(r.stops).toBe(1);
  expect(r.reloads).toBe(0);
  expect(r.mounts).toBe(1);
  expect(r.unhandled || 0).toBe(0);
});
