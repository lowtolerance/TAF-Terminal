import net from 'node:net'
import {createHash} from 'node:crypto'
import ssh from 'ssh2'
import xterm from '@xterm/headless'
import {encodeCP437,decodeCP437} from './vendor/src/term/cp437.js'

export const fingerprint=key=>'SHA256:'+createHash('sha256').update(key).digest('base64url').replace(/-/g,'+').replace(/_/g,'/')
export function profile(p){
  const {name,host,protocol,port=protocol==='ssh'?22:23,encoding=protocol==='ssh'?'utf8':'cp437',pin}=p
  if(typeof name!=='string'||!/^[ -~]{1,48}$/.test(name)||!name.trim()||
    typeof host!=='string'||!/^[a-z0-9.:-]{1,253}$/i.test(host)||
    !Number.isInteger(port)||port<1||port>65535||!['ssh','telnet'].includes(protocol)||
    !['cp437','utf8'].includes(encoding))throw Error('Invalid board profile')
  if(protocol==='ssh'&&(typeof pin!=='string'||!/^SHA256:[A-Za-z0-9+/]{43}$/.test(pin)))throw Error('SSH needs a verified SHA256 fingerprint')
  return {name,host,protocol,port,encoding,pin:protocol==='ssh'?pin:undefined}
}
const escapeIAC=b=>Buffer.from(b.toString('latin1').replaceAll('\xff','\xff\xff'),'latin1')
export class Telnet{
  state='data'
  options=new Set()
  constructor(write,cols,rows,term){
    Object.assign(this,{write,cols,rows,term})
  }
  sub(option,data){
    this.write(Buffer.concat([Buffer.from([255,250,option]),escapeIAC(data),Buffer.from([255,240])]))
  }
  resize(cols,rows){
    this.cols=cols;this.rows=rows
    if(this.options.has(31))this.sub(31,Buffer.from([cols>>8,cols,rows>>8,rows]))
  }
  negotiate(op,n){
    const us=op>=253,id=us?n:256+n
    const enabled=op===253||op===251
    const accept=(us?[0,3,24,31]:[0,1,3]).includes(n)
    if(!enabled&&!this.options.has(id))return
    if(enabled&&this.options.has(id))return
    const yes=enabled&&accept
    if(yes)this.options.add(id)
    else this.options.delete(id)
    this.write(Buffer.from([255,us?(yes?251:252):(yes?253:254),n]))
    if(yes&&us&&n===31)this.resize(this.cols,this.rows)
  }
  receive(buf){
    const out=[]
    for(const n of buf){
      switch(this.state){
        case 'data': if(n===255)this.state='iac';else out.push(n);break
        case 'iac':
          this.state='data'
          if(n===255)out.push(n)
          if(n>=251&&n<=254){this.op=n;this.state='option'}
          if(n===250){this.bytes=[];this.state='sub'}
          break
        case 'option':this.negotiate(this.op,n);this.state='data';break
        case 'sub':
          if(n===255)this.state='end'
          else if(this.bytes.length<64)this.bytes.push(n)
          break
        case 'end':
          if(n===240){
            if(this.bytes[0]===24&&this.bytes[1]===1&&this.options.has(24))
              this.sub(24,Buffer.from('\0'+this.term))
            this.state='data'
          }else{
            if(n===255&&this.bytes.length<64)this.bytes.push(255)
            this.state='sub'
          }
      }
    }
    return Buffer.from(out)
  }
}
export class Link{
  state='Connecting'
  dirty=true
  parked=false
  activity=false
  constructor(board,cols,rows,login={}){
    this.board=profile(board)
    const {host,port,protocol,pin,encoding}=this.board
    const term=encoding==='cp437'?'ANSI':'xterm-256color'
    this.vt=new xterm.Terminal({allowProposedApi:true,cols,rows,scrollback:1000})
    for(const final of ['h','l'])this.vt.parser.registerCsiHandler({prefix:'?',final},params=>{
      if(params.includes(1006))this.sgr=final==='h'
      return false
    })
    this.vt.onWriteParsed(()=>{
      this.dirty=true
      if(this.parked)this.activity=true
    })
    this.vt.onData(data=>{
      if(/^\x1b\[[?0-9;]+R$/.test(data))this.send(data)
    })
    const ready=stream=>{
      if(this.closed){stream.destroy();return}
      this.stream=stream
      this.state='Online'
      this.dirty=true
      stream.on('error',()=>this.close('Stream error'))
      stream.on('close',()=>this.close())
      stream.on('data',chunk=>{
        if(this.closed)return
        const bytes=this.telnet?this.telnet.receive(chunk):chunk
        if(!bytes.length)return
        stream.pause()
        this.vt.write(encoding==='cp437'?decodeCP437(bytes):bytes,()=>{
          if(!this.closed)stream.resume()
        })
      })
    }
    this.timer=setTimeout(()=>this.close('Connect timeout'),20000)
    if(protocol==='ssh'){
      const client=this.client=new ssh.Client()
      client.on('error',()=>this.close('SSH login or connection failed'))
      client.on('close',()=>this.close())
      client.on('ready',()=>{
        if(this.closed)return
        client.shell({term,cols:this.vt.cols,rows:this.vt.rows},(err,stream)=>{
          if(err)return this.close('Shell unavailable')
          clearTimeout(this.timer)
          ready(stream)
        })
      })
      try{
        client.connect({host,port,username:login.username,password:login.password,readyTimeout:15000,
          hostVerifier:key=>{
            const ok=fingerprint(key)===pin
            if(!ok)this.mismatch=true
            return ok
          }})
      }catch{this.close('Invalid SSH credentials')}
    }else{
      const socket=this.socket=net.connect({host,port})
      this.telnet=new Telnet(b=>this.write(b),cols,rows,term)
      socket.on('error',()=>this.close('Connection failed'))
      socket.on('close',()=>this.close())
      socket.on('connect',()=>{clearTimeout(this.timer);ready(socket)})
    }
  }
  write(buf){
    if(this.closed||!this.stream?.writable)return
    if(this.stream.writableLength>131072)return this.close('Output stalled')
    this.stream.write(buf)
  }
  send(text){
    if(!text)return
    const b=this.board.encoding==='cp437'?encodeCP437(text):Buffer.from(text)
    this.write(this.telnet?escapeIAC(b):b)
  }
  // Keep the top visible line attached to this board's normal buffer.
  // xterm moves the marker on reflow and retires it on history eviction.
  get scroll(){
    const a=this.vt.buffer.active
    if(!this.anchor||a.type!=='normal')return 0
    return Math.max(0,a.baseY-Math.max(0,this.anchor.line))
  }
  moveHistory(delta){
    const a=this.vt.buffer.active
    const back=Math.min(a.baseY,Math.max(0,this.scroll+delta))
    this.anchor?.dispose()
    this.anchor=back?this.vt.registerMarker(-a.cursorY-back):undefined
    this.dirty=true
  }
  resize(cols,rows){
    if(this.closed||this.vt.cols===cols&&this.vt.rows===rows)return
    this.vt.resize(cols,rows)
    this.dirty=true
    this.telnet?.resize(cols,rows)
    this.stream?.setWindow?.(rows,cols,0,0)
  }
  close(reason='Disconnected'){
    if(this.closed)return
    this.closed=this.dirty=true
    this.state=this.mismatch?'SSH host key mismatch':reason
    clearTimeout(this.timer)
    this.socket?.destroy()
    this.stream?.destroy()
    this.client?.end()
    this.client?.destroy()
  }
  dispose(){this.close();this.anchor?.dispose();this.vt.dispose()}
}
