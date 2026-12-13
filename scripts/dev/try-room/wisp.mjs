// Private Wisp v1 subset for the Unkernel demo. No arbitrary destinations or UDP.
// https://github.com/MercuryWorkshop/wisp-protocol
import { connect, isIP } from 'node:net';
import { lookup } from 'node:dns';
import ipaddr from 'ipaddr.js';
import { WebSocketServer } from 'ws';

// Resolve once and pin the actual TCP socket to the public IPv4 result.
// Never fall back to host loopback, tailnet, link-local or LAN destinations.
function publicLookup(host,options,callback){
  lookup(host,{family:4,all:true},(err,results)=>{
    const publicIP=results?.find(({address})=>ipaddr.parse(address).range()==='unicast');
    if(err || !publicIP) return callback(err || Error('Private destination'));
    callback(null,publicIP.address,4);
  });
}
const sockets=new WebSocketServer({noServer:true,maxPayload:131072,perMessageDeflate:false});

export function upgradeReader(req,socket,head){
  if(sockets.clients.size>=8) return socket.destroy();
  sockets.handleUpgrade(req,socket,head,ws=>{
    const streams=new Map();
    function packet(type,id,bytes){
      if(ws.readyState!==1) return;
      if(ws.bufferedAmount>4194304) return ws.terminate();
      const header=Buffer.alloc(5);
      header[0]=type;
      header.writeUInt32LE(id,1);
      ws.send(Buffer.concat([header,bytes]));
    }
    const credit=id=>packet(3,id,Buffer.from([8,0,0,0]));
    const close=(id,reason)=>packet(4,id,Buffer.from([reason]));
    credit(0);
    ws.on('message',(data,binary)=>{
      if(!binary || data.length<5) return ws.terminate();
      const type=data[0], id=data.readUInt32LE(1);
      const stream=streams.get(id);
      if(type===1){
        if(!id || stream || data.length<9) return ws.terminate();
        const host=data.toString('utf8',8).toLowerCase();
        if(data[5]!==1 || ![80,443].includes(data.readUInt16LE(6)) || streams.size>=64 ||
          host.length>253 || !/^[a-z0-9.-]+$/.test(host) || !host.includes('.') ||
          (isIP(host) && ipaddr.parse(host).range()!=='unicast'))
          return close(id,0x44);
        const peer=connect({host,port:data.readUInt16LE(6),lookup:publicLookup,family:4,autoSelectFamily:false});
        streams.set(id,peer);
        let received=0;
        peer.setTimeout(90000,()=>peer.destroy());
        peer.on('data',chunk=>{
          received+=chunk.length;
          if(received>67108864) return peer.destroy();
          packet(2,id,chunk);
        });
        peer.on('error',()=>peer.destroy());
        peer.on('close',failed=>{
          streams.delete(id);
          close(id,failed?3:2);
        });
      } else if(type===2 && stream){
        if(stream.bytesWritten+data.length>8388608) return stream.destroy();
        stream.write(data.subarray(5),()=>credit(id));
      } else if(type===4) stream?.destroy();
    });
    ws.on('error',()=>ws.terminate());
    ws.on('close',()=>{for(const peer of streams.values()) peer.destroy();});
  });
}

