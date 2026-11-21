const esbuild = require('esbuild');
const path = require('node:path'), os = require('node:os');
const fs=require('node:fs'),assert=require('node:assert/strict');
const root=path.resolve(__dirname, '../..');
const output=fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-native-invite-test-'));
const nodePaths=[path.join(root, 'node_modules'), ...(process.env.NODE_PATH || '').split(path.delimiter)].filter(Boolean);
(async()=>{
const plugin={name:'native-test-boundaries',setup(build){
 build.onResolve({filter:/^(react|react\/jsx-runtime)$/},a=>({path:require.resolve(a.path),external:true}));
 build.onResolve({filter:/^(expo-linking|expo-secure-store|react-native|@aglit-ai\/types|@aglit-ai\/public-api-client)$/},a=>({path:a.path,namespace:'fixture'}));
 build.onLoad({filter:/.*/,namespace:'fixture'},a=>({resolveDir:root,contents:{
 'expo-linking':'export const getInitialURL=()=>globalThis.inviteFixture.getInitialURL(); export const addEventListener=(_,fn)=>{globalThis.inviteFixture.listeners.add(fn);return {remove:()=>globalThis.inviteFixture.listeners.delete(fn)}};',
 'expo-secure-store':'export const getItemAsync=async()=>globalThis.inviteFixture.saved;export const setItemAsync=async(_,v)=>{globalThis.inviteFixture.saved=v};export const deleteItemAsync=async()=>{globalThis.inviteFixture.saved=null};',
 '@aglit-ai/types':`export * from '${root}/packages/types/src/team-invitation-links.ts'; export const isValidChatModeParam=v=>['chat','voice','speak'].includes(v);`,
 '@aglit-ai/public-api-client':'export class PublicApiClientError extends Error {constructor(){super("Unauthorized");this.status=401}}',
 'react-native':`import React from 'react';export const SafeAreaView=({children})=>React.createElement('div',null,children);export const ScrollView=SafeAreaView;export const Text=({children,accessibilityRole})=>React.createElement('span',{role:accessibilityRole},children);export const TouchableOpacity=({children,onPress,disabled})=>React.createElement('button',{onClick:onPress,disabled},children);export const ActivityIndicator=()=>React.createElement('span',null,'Loading');export const StyleSheet={create:v=>v};`
 }[a.path]}));
}};
for(const [src,out] of [['hooks/usePendingTeamInvitation.ts','hook'],['components/pages/MobileTeamInvitationPage.tsx','page']])await esbuild.build({entryPoints:[root+'/packages/mobile-app/'+src],outfile:path.join(output, out+'.cjs'),bundle:true,platform:'node',format:'cjs',jsx:'automatic',nodePaths,plugins:[plugin],logLevel:'silent'});
const {JSDOM}=require('jsdom'); const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'https://console.aglit.ai'});global.window=dom.window;global.document=dom.window.document;global.HTMLElement=dom.window.HTMLElement;Object.defineProperty(global,'navigator',{value:dom.window.navigator,configurable:true});
const React=require('react'),{renderHook,render,waitFor,act,screen,fireEvent,cleanup}=require('@testing-library/react');
const {usePendingTeamInvitation}=require(path.join(output,'hook.cjs'));
global.inviteFixture={saved:null,listeners:new Set(),getInitialURL:async()=> 'https://console.aglit.ai/invitations/demo-team'};
let hook=renderHook(()=>usePendingTeamInvitation());await waitFor(()=>assert.equal(hook.result.current.ready,true));assert.equal(hook.result.current.teamId,'demo-team');await waitFor(()=>assert.equal(global.inviteFixture.saved,'demo-team'));hook.rerender();assert.equal(hook.result.current.teamId,'demo-team');hook.unmount();
global.inviteFixture.getInitialURL=async()=>null;hook=renderHook(()=>usePendingTeamInvitation());await waitFor(()=>assert.equal(hook.result.current.ready,true));assert.equal(hook.result.current.teamId,'demo-team');act(()=>hook.result.current.clear());await waitFor(()=>assert.equal(global.inviteFixture.saved,null));hook.unmount();
let resolveInitial;global.inviteFixture={saved:'old-team',listeners:new Set(),getInitialURL:()=>new Promise(resolve=>resolveInitial=resolve)};
hook=renderHook(()=>usePendingTeamInvitation());act(()=>{for(const listener of global.inviteFixture.listeners)listener({url:'aglit-ai://invitations/new-team'})});await act(async()=>resolveInitial('https://console.aglit.ai/invitations/stale-team'));await waitFor(()=>assert.equal(hook.result.current.ready,true));assert.equal(hook.result.current.teamId,'new-team');hook.unmount();
global.inviteFixture={saved:'old-team',listeners:new Set(),getInitialURL:async()=> 'aglit-ai://chats?employeeId=employee&sessionId=chat&deviceId=device'};
hook=renderHook(()=>usePendingTeamInvitation());await waitFor(()=>assert.equal(hook.result.current.ready,true));assert.equal(hook.result.current.teamId,null);hook.unmount();
const {MobileTeamInvitationPage}=require(path.join(output,'page.cjs'));const pending={teamId:'demo-team',teamName:'Support & Demo Squad',managerName:'Milly',managerEmail:'milly@aglit.ai',status:'pending'};const accepted={...pending,status:'accepted',conversation:{deviceId:'milly',employeeId:'milly-agent',sessionId:'welcome'}};const calls=[];let opened=null;
const client={invoke:async(path,input)=>{calls.push([path,input]);return path.endsWith('/accept')?accepted:{invitations:[pending]}}};
render(React.createElement(MobileTeamInvitationPage,{teamId:'demo-team',email:'recipient@example.com',client,onSignIn:()=>assert.fail('unexpected sign-in'),onContinue:async value=>{opened=value}}));
fireEvent.click(await screen.findByRole('button',{name:'Accept invitation'}));await screen.findByText('You’re part of the team.');assert.deepEqual(calls.at(-1),['/companies/teams/:teamId/accept',{teamId:'demo-team'}]);fireEvent.click(await screen.findByRole('button',{name:'Continue with Milly'}));await waitFor(()=>assert.deepEqual(opened,accepted));assert.equal(screen.queryByRole('button',{name:'Retry'}),null);cleanup();dom.window.close();
console.log('PASS: native HTTPS/cold/warm invite, persistence across sign-in and restart, clear on completion, stale-initial-link race, explicit chat precedence, native acceptance and server-bound Milly conversation.');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(output,{recursive:true,force:true}));
