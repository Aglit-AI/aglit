'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
// GUI runners may resolve Homebrew's newer pod before the installed pinned shim.
function iosPodCommand({home=os.homedir(),exists=fs.existsSync}={}) {
 const pinned=path.join(home,'.local/bin/pod');
 return exists(pinned)?pinned:'pod';
}
module.exports={iosPodCommand};
