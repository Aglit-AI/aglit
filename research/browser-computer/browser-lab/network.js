import {article} from './wiki.mjs';
// Dillo's HTTP proxy socket terminates here, inside the tab. No listener on the host.
export async function readerNetwork(CX,notify) {
  const loop = await CX.StreamNetwork({});
  const reader = {
    up:async()=>{},
    TCPServerSocket:()=>null,
    UDPSocket:()=>null,
    TCPSocket(remoteAddress,remotePort) {
      if(String(remoteAddress)!=='127.0.0.1'||Number(remotePort)!==8890) return null;
      let input='', replied=false, ended=false, finish, stream;
      const closed=new Promise(resolve=>finish=resolve);
      const close=async()=>{
        if(ended) return;
        ended=true;
        try{stream.close();}catch{}
        finish();
      };
      const readable=new ReadableStream({start(c){stream=c;},cancel:close});
      const writable=new WritableStream({
        async write(bytes) {
          if(replied || ended) return;
          input+=new TextDecoder().decode(bytes);
          if(input.length>8192) return close();
          if(!input.includes('\r\n\r\n')) return;
          replied=true;
          const path=/^GET http:\/\/en\.wikipedia\.org(?::80)?(\/wiki\/[^\s?#]{1,500}) HTTP\/1\.[01]\r\n/.exec(input)?.[1];
          let code=400, html='';
          if(path){
            notify('Fetching '+path);
            try {
              ({code,html}=await article(path));
            } catch {code=502;}
          }
          if(ended) return;
          notify('Browser fetch · '+code+' · '+(path||'invalid request'));
          const encoder=new TextEncoder();
          const page=encoder.encode(html||'<h1>Article unavailable</h1><a href="/wiki/Potato">Go home</a>');
          stream.enqueue(encoder.encode('HTTP/1.1 '+code+(code===200?' OK':' Error')+'\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\nContent-Length: '+page.length+'\r\n\r\n'));
          for(let pos=0;pos<page.length;pos+=8192) stream.enqueue(page.slice(pos,pos+8192));
          await close();
        },
        close,abort:close,
      });
      return {opened:Promise.resolve({remoteAddress,remotePort,localAddress:'127.0.0.1',localPort:40000,readable,writable}),closed,close};
    }
  };
  return CX.RoutingNetwork({networks:[loop,reader],route:(_,addr,port)=>Number(port)===8890?reader:loop});
}
