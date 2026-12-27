import './check-host.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import {once} from 'node:events'
import {generateKeyPairSync} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import ssh from 'ssh2'
import {Link,Telnet,profile,fingerprint} from './connection.js'
import {terminal} from './terminal.js'
import {TerminalSession} from './vendor/src/session/index.js'
import {MemoryTransport} from './vendor/src/transport/memory.js'
import {makeCaps} from './vendor/src/term/caps.js'
import {runApp} from './vendor/src/runtime/index.js'

async function until(fn){
  for(let i=0;i<250;i++){if(fn())return;await wait(20)}
  assert.fail('Timeout waiting for '+fn)
}
test('fragmented Telnet options, window size escaping and binary IAC',()=>{
  const replies=[]
  const t=new Telnet(b=>replies.push([...b]),255,24,'ANSI')
  const out=[]
  for(const b of [255,253,31,255,253,24,255,250,24,1,255,240,255,251,99,255,255,65])
    out.push(...t.receive([b]))
  assert.deepEqual(out,[255,65])
  assert.deepEqual(replies,[[255,251,31],[255,250,31,0,255,255,0,24,255,240],
    [255,251,24],[255,250,24,0,65,78,83,73,255,240],[255,254,99]])
  assert.throws(()=>profile({host:'localhost',protocol:'ssh',name:'BBS'}))
})
async function harness(t,boards,mouse,allowed){
  const wire=new MemoryTransport({caps:mouse?makeCaps('modern',{mouse:'sgr'}):makeCaps('ansi'),capacity:2048})
  const s=new TerminalSession(wire)
  const task=runApp(s,terminal,{boards,allowed})
  t.after(()=>{s.close()})
  const type=str=>wire.send(Buffer.from(str))
  const see=str=>until(()=>s.screen.ch.join('').includes(str))
  await see('BBS DIRECTORY')
  return {wire,s,task,type,see}
}
test('mouse dial, CP437, safe painting, two live boards, resume and hangup',{timeout:20000},async t=>{
  const peers=[]
  const server=net.createServer(sock=>{
    const p={sock,received:''}
    peers.push(p)
    sock.on('data',data=>p.received+=data.toString('latin1'))
    sock.write(Buffer.from('\x1b[31m\xdb Board '+peers.length+'\x1b]52;c;dGVzdA==\x07\x1b[?1000h\x1b[?1006h','latin1'))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{for(const p of peers)p.sock.destroy();server.close()})
  const boards=['First','Second'].map(name=>profile({name,host:'127.0.0.1',port:server.address().port,protocol:'telnet'}))
  const {s,type,see,task,wire}=await harness(t,boards,true)
  type('\x1b[<0;5;4M')
  await see('unencrypted')
  type('y\r')
  await see('█ Board 1')
  assert.ok(!Buffer.concat(wire.take()).includes('dGVzdA=='))
  type('\x1b[<0;9;4M')
  await until(()=>peers[0].received.includes('\x1b[<0;9;4M'))
  type('\x1b[20~\x1b[B\ry\r')
  await see('█ Board 2')
  type('second\r')
  await until(()=>peers[1].received.includes('second\r'))
  type('\x1b[20~\x1b[A\r')
  await see('█ Board 1')
  assert.equal(peers.length,2)
  type('\x1b[21~q')
  await task
  await until(()=>peers.every(p=>p.sock.destroyed))
})
test('SSH rejects key changes before auth, accepts pinned login, resizes and routes keys',{timeout:20000},async t=>{
  const pem=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs1'})
  const pin=fingerprint(ssh.utils.parseKey(pem).getPublicSSH())
  let attempts=0,received='',cols
  const server=new ssh.Server({hostKeys:[pem]},client=>{
    client.on('error',()=>{})
    client.on('authentication',ctx=>{
      if(ctx.method!=='password')return ctx.reject(['password'])
      attempts++
      if(ctx.username==='guest'&&ctx.password==='fixture')ctx.accept()
      else ctx.reject()
    })
    client.on('ready',()=>client.on('session',accept=>{
      const session=accept()
      session.on('pty',(ok,no,info)=>{cols=info.cols;ok()})
      session.on('window-change',(ok,no,info)=>{cols=info.cols;ok?.()})
      session.on('shell',ok=>{
        const shell=ok()
        shell.on('data',b=>received+=b)
        shell.write('Welcome to the station')
      })
    }))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const good=profile({name:'Local',host:'127.0.0.1',port:server.address().port,protocol:'ssh',pin})
  const bad=new Link({...good,pin:'SHA256:'+'A'.repeat(43)},80,24,{username:'guest',password:'fixture'})
  await until(()=>bad.closed)
  assert.match(bad.state,/mismatch/)
  assert.equal(attempts,0)
  bad.dispose()
  const {wire,type,see,task}=await harness(t,[good],false)
  type('\rguest\rfixture\r')
  await see('Welcome to the station')
  assert.ok(!Buffer.concat(wire.take()).includes('fixture'))
  assert.equal(attempts,1)
  wire.resize(100,32)
  await until(()=>cols===100)
  type('\x1b[Ahello\r')
  await until(()=>received.includes('\x1b[Ahello\r'))
  type('\x1b[21~q')
  await task
})

test('access revoked during a pending key read closes the link before forwarding', {timeout:15000},async t=>{
  let peer,received='',permitted=true
  const server=net.createServer(socket=>{
    peer=socket
    socket.on('data',data=>received+=data.toString('latin1'))
    socket.write('Revocation fixture')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{peer?.destroy();server.close()})
  const board=profile({name:'Test',host:'127.0.0.1',port:server.address().port,protocol:'telnet'})
  const {type,see,task}=await harness(t,[board],false,()=>permitted)
  type('\ry\r')
  await see('Revocation fixture')
  permitted=false
  type('!')
  await see('Access changed')
  await until(()=>peer.destroyed)
  assert.equal(received.includes('!'),false)
  type('q')
  await task
})
