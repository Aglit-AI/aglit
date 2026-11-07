'use strict';
/** Electron 39-44 opt into CoreAudio taps without an automatic SCK fallback.
 * Keep screen/audio capture on the OS-permission-protected SCK path in those
 * versions. Chromium removed this compatibility switch in Electron 45.
 * https://github.com/electron/electron/blob/v43.4.1/docs/api/desktop-capturer.md
 */
function configureMacScreenCapture(app,version=process.versions.electron){
 const major=Number(String(version||'').split('.')[0]);
 if(process.platform!=='darwin'||!Number.isInteger(major)||major<39||major>44)return false;
 if(app.isReady())throw Error('Screen capture compatibility must be selected before native startup');
 const disabled=new Set(app.commandLine.getSwitchValue('disable-features').split(',').map(x=>x.trim()).filter(Boolean));
 disabled.add('MacCatapLoopbackAudioForScreenShare');
 app.commandLine.appendSwitch('disable-features',[...disabled].join(','));
 return true;
}
module.exports={configureMacScreenCapture};
