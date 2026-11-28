import {MOBILE_PINNED_APP_ORIGIN} from './mobileAppIdentity';
import {isDevice} from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import {Platform} from 'react-native';
import {accountServerOrigin,type AccountServerSelection} from '../../host-setup-shared/src/account-server/controller';
const KEY='aglit_account_server_selection_v1';
export const MOBILE_ACCOUNT_SERVER_RETURN_TO_LOGIN_KEY = 'aglit_account_server_return_to_login_v1';
export const mobileAccountServerAllowsLoopback=
 (typeof __DEV__!=='undefined'&&__DEV__)||Platform.OS==='ios'&&isDevice===false;
export function readMobileAccountServer():AccountServerSelection{
 if(MOBILE_PINNED_APP_ORIGIN)return {origin:null,revision:'hosted'};
 const raw=SecureStore.getItem(KEY);if(!raw)return {origin:null,revision:'hosted'};
 const value=JSON.parse(raw);if(!value||Object.keys(value).some(key=>!['origin','revision','workerIdentityPublicKey'].includes(key))||typeof value.revision!=='string'||value.origin!==null&&accountServerOrigin(value.origin,mobileAccountServerAllowsLoopback)!==value.origin)throw Error('Account server settings invalid');return value;
}
export async function saveMobileAccountServer(value:AccountServerSelection){
 if(MOBILE_PINNED_APP_ORIGIN){
  if(value.origin!==null&&value.origin!==MOBILE_PINNED_APP_ORIGIN)throw Error('Aglit (Dev) uses dev.aglit.ai.');
  return;
 }
 await SecureStore.setItemAsync(KEY,JSON.stringify(value));
}
