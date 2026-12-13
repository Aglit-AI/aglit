import { MobileTerminal } from '../../../packages/mobile-app/on-device-computer/terminal';
import { MobileWorkspace } from '../../../packages/mobile-app/on-device-computer/workspace';
import { commands, documents, fields, valid } from './project.mjs';

// One disposable, network-disabled mobile workspace per command. No disk or host shell.
self.onmessage = async ({data: {command, data}}) => {
  try {
    if (!commands.includes(command) || !fields.every(field => valid(field, data[field]))) {
      throw Error('Unknown command or invalid project.');
    }
    const workspace = new MobileWorkspace({
      '/': {kind: 'directory'}, '/home': {kind: 'directory'},
      '/home/mobile': {kind: 'directory'}, '/tmp': {kind: 'directory'},
    }, async () => {});
    for (const [path, text] of Object.entries(documents(data))) await workspace.write(path, text);
    const terminal = new MobileTerminal(workspace, async () => {throw Error('No navigation in a room')});
    self.postMessage({output: await terminal.execute(command)});
  } catch {
    self.postMessage({error: 'The local terminal could not read that file.'});
  }
};
