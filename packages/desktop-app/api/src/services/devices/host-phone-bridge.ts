import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import {parseHostPhoneBridge} from '@aglit-ai/types/device-registration';
import {PathManager} from '../../utils/path-manager';
import {readCustomerGuestLocalOwner} from '../user/customer-guest-local-owner';

/** Credentials remain in the private native profile. Read at request/runtime
 * admission so reconnect provisioning needs no environment modification.
 */
export function hostPhoneBridgeConfiguration(): {bridgeUrl?: string; token: string} {
  const owner=readCustomerGuestLocalOwner();
  if(owner?.kind==='customer-local-guest-owner-v1'){
    const root=PathManager.getUserDataPath();readCustomerGuestLocalOwner(root);
    const file=path.join(root,'host-phone-bridge.json');
    let exists=true;try{fs.lstatSync(file)}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;exists=false}
    if(exists){
      const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
      try{
        const st=fs.fstatSync(fd);
        if(!st.isFile()||st.uid!==process.getuid?.()||st.nlink!==1||(st.mode&0o777)!==0o600||st.size<1||st.size>8192||fs.realpathSync(file)!==file)
          throw Error('Private Host phone connection required');
        const bytes=fs.readFileSync(fd),named=fs.lstatSync(file),held=fs.fstatSync(fd);
        const same=(s:fs.Stats)=>s.dev===st.dev&&s.ino===st.ino&&s.size===st.size&&s.mtimeMs===st.mtimeMs&&s.ctimeMs===st.ctimeMs&&s.mode===st.mode&&s.uid===st.uid;
        if(!same(named)||!same(held)||JSON.stringify(readCustomerGuestLocalOwner(root))!==JSON.stringify(owner))
          throw Error('Original Host phone connection changed');
        const record=parseHostPhoneBridge(JSON.parse(bytes.toString('utf8')),owner);
        return {bridgeUrl:record.bridgeUrl,token:record.token};
      }finally{fs.closeSync(fd)}
    }
  }
  const configured = process.env.AGLIT_HOST_IOS_DEVICE_BRIDGE_URL?.trim();
  if (!owner && !configured && process.platform === 'darwin') {
    // Reuse this OS user's installed localhost bridge configuration. No network
    // scanning, guessed peer hosts, credential copying or new access grant.
    const file = path.join(os.homedir(), 'Library/LaunchAgents/ai.aglit.host-ios-bridge.plist');
    let stat: fs.Stats | undefined;
    try { stat = fs.lstatSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (stat) {
      if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) || stat.size > 65536)
        throw Error('Original installed Host bridge required');
      const plist = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], {
        input: fs.readFileSync(file), encoding: 'utf8', timeout: 2000, maxBuffer: 65536,
      })) as { Label?: string; ProgramArguments?: string[]; EnvironmentVariables?: Record<string, string> };
      const script = path.join(os.homedir(), 'Library/Application Support/Aglit AI/host-ios-bridge/host-ios-device-bridge.js');
      const env = plist.EnvironmentVariables ?? {}, port = Number(env.AGLIT_HOST_IOS_BRIDGE_PORT);
      if (plist.Label !== 'ai.aglit.host-ios-bridge' || !plist.ProgramArguments?.includes(script) ||
          !['127.0.0.1', '::1'].includes(env.AGLIT_HOST_IOS_BRIDGE_BIND) || !Number.isInteger(port) || port < 1 || port > 65535)
        throw Error('Original localhost Host bridge required');
      return { bridgeUrl: `http://${env.AGLIT_HOST_IOS_BRIDGE_BIND === '::1' ? '[::1]' : '127.0.0.1'}:${port}`,
        token: env.AGLIT_HOST_IOS_BRIDGE_TOKEN || '' };
    }
  }
  return {bridgeUrl:configured||undefined, token:process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN||''};
}
