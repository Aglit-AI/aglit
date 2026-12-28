'use strict';
// OpenSSH ProxyCommand: stdout is exclusively SSH wire bytes.
const path = require('node:path');
const { control } = require('./control.cjs');

const { once } = require('node:events');

async function main() {
  const id = process.argv[2];
  if (process.argv.length !== 3 || !/^[a-f0-9-]{36}$/.test(id ?? '')) throw Error('Invalid SSH proxy');
  const configPath = path.join(process.env.AGLIT_PROJECT_MOUNT_PROFILE || require('./installation.cjs').profile, 'ipc/sdk-ipc.json');
  let pending = Buffer.alloc(0), eof = false, sequence = 0;
  const input = process.stdin;
  let canWake = false, polling = false;
  // Coalesce a burst into one signal. The ordinary sequenced exchange
  // remains the sole reader and writer, including on older Desktop builds.
  const wake = () => {
    if (!polling) return;
    polling = false;
    void control(configPath, 'ssh-exchange', {
      tunnel_id:id, sequence:String(sequence), data:'', eof:'false', wake:'true',
    }).catch(() => {}); // The original poll will still time out normally.
  };
  input.on('data', bytes => { pending = Buffer.concat([pending,bytes]); if (pending.length >= 65536) input.pause(); wake(); });
  input.on('end', () => { eof = true; wake(); });
  input.on('error', () => { eof = true; wake(); });
  // The Desktop holds an empty exchange open until output arrives once a tunnel
  // is idle. After delivering output, give the local ssh client a moment to
  // answer so its reply rides the next exchange instead of waiting that out.
  const replyWindow = ms => pending.length || eof ? undefined : new Promise(resolve => {
    const done = () => { clearTimeout(timer); input.off('data', done); input.off('end', done); resolve(); };
    const timer = setTimeout(done, ms);
    input.once('data', done); input.once('end', done);
  });
  try {
    for (;;) {
      const data = pending.subarray(0,16384); pending = pending.subarray(data.length);
      polling = canWake && !data.length && !eof;
      if (pending.length < 32768 && !eof) input.resume();
      const result = await control(configPath, 'ssh-exchange', { tunnel_id:id,sequence:String(sequence),data:data.toString('base64'),eof:String(eof && !pending.length) });
      polling = false;
      canWake = result.canWake === true;
      if (result.sequence !== sequence || typeof result.data !== 'string' || result.data.length > 21848 ||
          Buffer.from(result.data,'base64').toString('base64') !== result.data || typeof result.closed !== 'boolean') throw Error('Invalid SSH stream response');
      if (result.data && !process.stdout.write(Buffer.from(result.data,'base64'))) await once(process.stdout,'drain');
      sequence++;
      if (result.closed) break;
      if (result.data) await replyWindow(canWake ? 2 : 30);
    }
  } finally { input.pause(); await control(configPath,'ssh-close',{tunnel_id:id}).catch(()=>undefined); }
}
main().catch(error => { process.stderr.write('aglit SSH: '+error.message+'\n');process.exitCode=1; });
