import { renderToStaticMarkup } from 'react-dom/server.browser';
import { DemoCharacter, parseCharacter } from '../../../packages/runtime-ui/src/browser-computer/Character';
import { data, room } from './room';
import { net } from './project.mjs';

export const bounds = {width:1024, height:576};
export const canvas = Object.assign(document.createElement('canvas'), bounds);
const palettes = {
  Sunset: ['#ffdfb3', '#41182f', '#ff542b', '#ff9f83'],
  Ocean: ['#103166', '#dafff4', '#16d8cd', '#7ec4ff'],
  Lilac: ['#ebdfff', '#361569', '#aa74ef', '#f297cb'],
};

// Only the festival artwork goes into the native streams. No tab or display capture.
export async function draw() {
  const {Headline, Details, Lineup, Theme, Headwear, Face, Color, Tickets, Price} = data;
  const [paper,ink,sun,wave] = palettes[Theme as keyof typeof palettes];
  const character = parseCharacter([Headwear,Face,Color].join(' '))!;
  const ctx = canvas.getContext('2d')!;
  const mascot = new Image();
  mascot.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(renderToStaticMarkup(
    <svg xmlns="http://www.w3.org/2000/svg" width="340" height="290"><DemoCharacter character={character}/></svg>
  ));
  await mascot.decode().catch(() => {});
  ctx.setTransform(bounds.width / 1120,0,0,bounds.height / 630,0,0);
  ctx.fillStyle = paper;
  ctx.fillRect(0,0,1120,630);
  ctx.fillStyle = sun;
  ctx.beginPath(); ctx.arc(895,247,205,0,2*Math.PI); ctx.fill();
  if (mascot.naturalWidth) ctx.drawImage(mascot,725,82,340,290);
  for (let i=0; i<24; i++) {
    ctx.strokeStyle = i<10 ? wave : sun;
    ctx.lineWidth = 2+i/3;
    ctx.beginPath(); ctx.moveTo(-10,455+i*11);
    ctx.bezierCurveTo(280,308+i*15,445,580+i*8,770,395+i*14);
    ctx.quadraticCurveTo(944,305+i*14,1140,410+i*10); ctx.stroke();
  }
  function label(text:string,x:number,y:number,size:number,width:number,weight=650) {
    ctx.fillStyle = ink;
    ctx.font = weight + ' ' + size + 'px system-ui';
    ctx.fillText(text,x,y,width);
  }
  label('Big Sur, CA     /     June 12–13',44,61,23,560);
  label(Headline,40,175,93,650,900);
  label(Details,45,232,30,630);
  label(Lineup,45,294,23,630);

  label(Tickets + ' tickets  ×  $' + Price,44,354,24,280);
  label('$' + net(data).toLocaleString('en-US') + ' net',337,354,24,230);
  label(room.online ? room.people + ' online' : 'Reconnecting…',465,61,20,180);
  ctx.resetTransform();
  return {...bounds, mimeType:'image/jpeg' as const, base64:canvas.toDataURL('image/jpeg',0.88).split(',')[1]};
}
