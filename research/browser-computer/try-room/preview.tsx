import { file, room } from './room';

// Native chat thumbnails show the latest source, never the user's display.
export const bounds = {width:1024, height:576};
export const canvas = Object.assign(document.createElement('canvas'), bounds);
export async function draw() {
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#11141d';
  ctx.fillRect(0,0,bounds.width,bounds.height);
  ctx.font = 'bold 26px system-ui';
  ctx.fillStyle = '#82e8c8';
  ctx.fillText('index.html     ·     ' + room.people + ' online',32,50);
  ctx.font = '20px monospace';
  ctx.fillStyle = '#e3e4f4';
  file('index.html').match(/.{1,78}/g)?.slice(0,15).forEach((line,i) => ctx.fillText(line,32,98+i*31));
  return {...bounds, mimeType:'image/jpeg' as const, base64:canvas.toDataURL('image/jpeg',0.88).split(',')[1]};
}
