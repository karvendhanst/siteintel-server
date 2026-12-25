import http from 'node:http';
import net from 'node:net';
import { lookup } from 'node:dns/promises';
import { isCrawlableUrl,isPrivateAddress } from './urlPolicy.js';

// Resolve each navigation, redirect and subresource once, then dial the validated IP.
export async function destination(url) {
  if (!isCrawlableUrl(url.href) || url.username || url.password || url.port) throw Error('Blocked destination');
  const host = url.hostname.replace(/^\[|\]$/g,'');
  const answers = await lookup(host,{all:true});
  if (!answers.length || answers.some(({address})=>isPrivateAddress(address))) throw Error('Blocked address');
  return answers.find(a=>a.family===4)?.address || answers[0].address;
}

export async function startProxy() {
  let remaining = 64*1024*1024;
  const sockets = new Set();
  function track(socket) {
    sockets.add(socket);
    socket.once('close',()=>sockets.delete(socket));
    socket.on('error',()=>socket.destroy());
    socket.setTimeout(30000,()=>socket.destroy());
  }
  function count(chunk) {
    remaining -= chunk.length;
    if (remaining<0) for (const socket of sockets) socket.destroy();
  }
  const server = http.createServer(async (req,res)=>{
    try {
      const url = new URL(req.url);
      if (url.protocol!=='http:' || remaining<=0) throw Error('Blocked');
      const host = await destination(url);
      const headers = {...req.headers,host:url.host,connection:'close'};
      delete headers['proxy-authorization'];
      delete headers['proxy-connection'];
      const remote = http.request({host,port:80,path:url.pathname+url.search,method:req.method,headers,agent:false},reply=>{
        res.writeHead(reply.statusCode,reply.headers);
        reply.on('error',()=>res.destroy());
        reply.on('data',count).pipe(res);
      });
      remote.on('socket',track);
      remote.on('error',()=>res.destroy());
      req.pipe(remote);
    } catch { res.writeHead(403).end(); }
  });
  server.on('connection',track);
  server.on('connect',async (req,client,head)=>{
    try {
      const url = new URL('https://'+req.url);
      if (!req.url.endsWith(':443') || remaining<=0) throw Error('Blocked');
      const host = await destination(url);
      if (client.destroyed) return;
      const remote = net.connect({host,port:443},()=>{
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) remote.write(head);
        remote.on('data',count).pipe(client);
        client.pipe(remote);
      });
      track(remote);
      client.once('close',()=>remote.destroy());
      remote.once('close',()=>client.destroy());
    } catch { client.destroy(); }
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  return {port:server.address().port,close(){
    server.close();
    for (const socket of sockets) socket.destroy();
  }};
}
