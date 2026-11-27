import { Alert, NativeModules, Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import type { NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';
import { nativeComputerIssuer } from './nativeGuestAdmission';

type Key = {publicKey:string; signature?:string};
type Identity = {device:string; namespace:string; employee:string};
const pending = new Map<string,Promise<void>>();
const digest = (value:string) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,value);

async function enroll(scope:string, local:Identity, context:NativeDeviceAssetContext, current:()=>Promise<void>) {
  const storageKey = 'project_enrolled_'+scope;
  if (await SecureStore.getItemAsync(storageKey)) return;
  const accepted = await new Promise<boolean>(resolve=>Alert.alert('Connect this phone to shared projects?',
    'Register this phone with your Aglit account so your computers can verify its project requests.',[
      {text:'Cancel',style:'cancel',onPress:()=>resolve(false)},
      {text:'Connect phone',onPress:()=>resolve(true)},
    ],{cancelable:true,onDismiss:()=>resolve(false)}));
  if (!accepted) throw Error('Phone project enrollment cancelled');
  await current();
  const target = new URL('/api/users/me/devices',context.runtimeBaseUrl);
  if (target.protocol !== 'https:' || target.origin !== nativeComputerIssuer()) throw Error('Verified account server required');
  const native = NativeModules.MobileProviderProxyModule;
  if (!native?.available || !native.projectIdentity) throw Error('Update the phone app to connect shared projects');
  const key:Key = await native.projectIdentity(scope,true,'');
  await current();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(target.toString(),{method:'POST',redirect:'error',credentials:'include',
      headers:{...context.headers,'Content-Type':'application/json'},signal:controller.signal,
      body:JSON.stringify({deviceId:local.device,employeeId:local.employee,
        deviceName:Platform.OS==='ios'?'Aglit on iOS':'Aglit on Android',publicKey:key.publicKey})});
    await current();
    if (!response.ok) throw Error('Phone enrollment failed (HTTP '+response.status+')');
    const saved = await response.json();
    if (saved.success!==true || saved.deviceId!==local.device) throw Error('Phone enrollment was not confirmed');
  } finally {
    clearTimeout(timer);
  }
  await current();
  await SecureStore.setItemAsync(storageKey,'1',{keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY});
}

export async function projectPhoneProof(local:Identity, context:NativeDeviceAssetContext, target:string, group:string,
    token:string, current:()=>Promise<void>) {
  if (!/^mobile-[a-f0-9-]{36}$/.test(local.device) || !context.accountId || await digest(context.accountId)!==local.namespace)
    throw Error('This phone computer needs a linked owner account');
  const scope = await digest(JSON.stringify([nativeComputerIssuer(),local.namespace,local.device]));
  let enrolling = pending.get(scope);
  if (!enrolling) {
    enrolling = enroll(scope,local,context,current).finally(()=>pending.delete(scope));
    pending.set(scope,enrolling);
  }
  await enrolling;
  await current();
  const expires = Math.floor(Date.now()/1000)+60;
  const message = ['aglit-project-smb-v1',local.device,target,group,await digest(token),String(expires)].join('\n');
  const signed:Key|null = await NativeModules.MobileProviderProxyModule.projectIdentity(scope,false,message);
  await current();
  if (!signed?.signature) throw Error('Phone project key unavailable');
  return {device_id:local.device,expires,signature:signed.signature};
}
