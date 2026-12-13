import { MobileTerminal } from '../../../packages/mobile-app/on-device-computer/terminal';
import { MobileWorkspace } from '../../../packages/mobile-app/on-device-computer/workspace';

// One disposable, network-disabled workspace per command. Only flat project files persist.
self.onmessage = async ({data: {command, files}}) => {
  try {
    const workspace = new MobileWorkspace({
      '/': {kind:'directory'}, '/home': {kind:'directory'},
      '/home/mobile': {kind:'directory'}, '/tmp': {kind:'directory'},
    }, async () => {});
    for (const [path, text] of Object.entries<string>(files)) await workspace.write(path, text);
    const terminal = new MobileTerminal(workspace, async () => {throw Error('Navigation disabled')});
    const output = await terminal.execute(command);
    const next: Record<string,string> = Object.create(null);
    for (const [path,node] of Object.entries(workspace.exportSnapshot())) {
      if (!path.startsWith('/home/mobile/')) continue;
      if (node.kind !== 'file') throw Error('Use flat files in /home/mobile.');
      next[path.slice('/home/mobile/'.length)] = node.content;
    }
    self.postMessage({output,files:next});
  } catch (error) {
    self.postMessage({error:String(error).slice(0,500)});
  }
};
