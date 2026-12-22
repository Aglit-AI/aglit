import * as SecureStore from 'expo-secure-store';
import * as ExpoCrypto from 'expo-crypto';
import * as Linking from 'expo-linking';
import {Alert} from 'react-native';
import {createAccountServerController,type NativeAccountSession} from '../../host-setup-shared/src/account-server/controller';
import {readMobileAccountServer,saveMobileAccountServer} from '../config/accountServerSelection';
import {API_BASE_URL,DEFAULT_ACCOUNT_SERVER_ORIGIN} from '../config/mobileRuntimeConfig';
import {scopedMobileStorageKey,USER_EMAIL_STORAGE_KEY,PUBLIC_SESSION_ID_STORAGE_KEY,CSRF_TOKEN_STORAGE_KEY,OAUTH_PROVIDER_STORAGE_KEY,REFRESH_TOKEN_STORAGE_KEY} from '../config/mobileStorageKeys';
const listeners=new Set<(session:NativeAccountSession)=>Promise<void>>();
export function subscribeMobileAccountServerSession(listener:(session:NativeAccountSession)=>Promise<void>){listeners.add(listener);return()=>{listeners.delete(listener);};}
const base64url=(value:Uint8Array)=>btoa(String.fromCharCode(...value)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
export const mobileAccountServerController=createAccountServerController({
 defaultOrigin:DEFAULT_ACCOUNT_SERVER_ORIGIN,allowLoopback:__DEV__,
 read:async()=>readMobileAccountServer(),save:saveMobileAccountServer,
 restartRequired:()=>(readMobileAccountServer().origin??DEFAULT_ACCOUNT_SERVER_ORIGIN)!==new URL(API_BASE_URL).origin,
 hasAccount:async()=>Boolean(await SecureStore.getItemAsync(PUBLIC_SESSION_ID_STORAGE_KEY)),
 user:async()=>{const raw=await SecureStore.getItemAsync(scopedMobileStorageKey('aglit_company_user_v1'));if(!raw)return null;const value=JSON.parse(raw);return Date.parse(value.expiresAt)>Date.now()&&await SecureStore.getItemAsync(PUBLIC_SESSION_ID_STORAGE_KEY)?value.user:null;},
 random:()=>base64url(ExpoCrypto.getRandomBytes(32)),
 challenge:async verifier=>{const hex=await ExpoCrypto.digestStringAsync(ExpoCrypto.CryptoDigestAlgorithm.SHA256,verifier);return base64url(Uint8Array.from(hex.match(/../g)!,value=>parseInt(value,16)));},
 openAuthorization:async(url,userCode)=>{
  // The browser covers this app, so show the code before opening it.
  if(userCode)await new Promise<void>((resolve,reject)=>Alert.alert('Your sign-in code is '+userCode,'Enter it on the sign-in page that opens next.',[
   {text:'Cancel',style:'cancel',onPress:()=>reject(Error('Sign-in cancelled.'))},
   {text:'Continue',onPress:()=>resolve()},
  ]));
  await Linking.openURL(url);
 },
 saveSession:async(origin,value)=>{
  if(readMobileAccountServer().origin!==origin||new URL(API_BASE_URL).origin!==origin)throw Error('Restart Aglit to apply the selected server.');
  await Promise.all([SecureStore.setItemAsync(PUBLIC_SESSION_ID_STORAGE_KEY,value.sessionId),SecureStore.setItemAsync(CSRF_TOKEN_STORAGE_KEY,value.csrfToken),SecureStore.setItemAsync(USER_EMAIL_STORAGE_KEY,String(value.user.email)),SecureStore.setItemAsync(OAUTH_PROVIDER_STORAGE_KEY,'email'),SecureStore.deleteItemAsync(REFRESH_TOKEN_STORAGE_KEY)]);
  await SecureStore.setItemAsync(scopedMobileStorageKey('aglit_company_user_v1'),JSON.stringify({user:value.user,expiresAt:value.expiresAt}));
  for(const listener of listeners)await listener(value);
 },
});
