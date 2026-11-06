import * as SecureStore from 'expo-secure-store';
import {accountServerOrigin,type AccountServerSelection} from '../../host-setup-shared/src/account-server/controller';
const KEY='aglit_account_server_selection_v1';
export function readMobileAccountServer():AccountServerSelection{
 const raw=SecureStore.getItem(KEY);if(!raw)return {origin:null,revision:'hosted'};
 const value=JSON.parse(raw);if(!value||Object.keys(value).some(key=>!['origin','revision','workerIdentityPublicKey'].includes(key))||typeof value.revision!=='string'||value.origin!==null&&accountServerOrigin(value.origin,__DEV__)!==value.origin)throw Error('Account server settings invalid');return value;
}
export async function saveMobileAccountServer(value:AccountServerSelection){await SecureStore.setItemAsync(KEY,JSON.stringify(value));}
