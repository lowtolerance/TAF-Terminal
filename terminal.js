import {Link,profile} from './connection.js'
import {truncate} from './vendor/src/term/width.js'

const keys={enter:'\r',backspace:'\x08',tab:'\t',escape:'\x1b',backtab:'\x1b[Z',
  insert:'\x1b[2~',delete:'\x1b[3~',pageup:'\x1b[5~',pagedown:'\x1b[6~',
  f1:'\x1bOP',f2:'\x1bOQ',f3:'\x1bOR',f4:'\x1bOS',f5:'\x1b[15~',
  f6:'\x1b[17~',f7:'\x1b[18~',f8:'\x1b[19~'}
const arrows={up:'A',down:'B',right:'C',left:'D',home:'H',end:'F'}
export function encode(k,app=false){
  if(k.ctrl&&/^[a-z]$/.test(k.name))return String.fromCharCode(k.name.charCodeAt(0)-96)
  if(k.name==='char')return k.ch
  if(arrows[k.name])return (app?'\x1bO':'\x1b[')+arrows[k.name]
  return keys[k.name]||''
}
function color(cell,fg){
  const value=fg?cell.getFgColor():cell.getBgColor()
  if(fg?cell.isFgRGB():cell.isBgRGB())return 0x1000000|value
  if(fg?cell.isFgDefault():cell.isBgDefault())return fg?7:0
  if(value<16)return value
  if(value>=232)return 0x1000000|((8+(value-232)*10)*65793)
  const level=i=>[0,95,135,175,215,255][Math.floor(i)%6],i=value-16
  return 0x1000000|(level(i/36)<<16)|(level(i/6)<<8)|level(i)
}
function paint(b,vt,scroll){
  const a=vt.buffer.active
  for(let y=0;y<Math.min(b.rows,vt.rows);y++){
    const row=a.getLine(a.baseY-scroll+y)
    if(!row)continue
    for(let x=0;x<Math.min(b.cols,vt.cols);x++){
      const cell=row.getCell(x)
      if(!cell?.getWidth())continue
      let fg=color(cell,true),bg=color(cell,false)
      if(cell.isBold()&&fg<8)fg+=8
      if(cell.isInverse())[fg,bg]=[bg,fg]
      const str=cell.isInvisible()?' ':cell.getChars().replace(/[\x00-\x1f\x7f-\x9f]/g,'')||' '
      b.put(x,y,str,{fg,bg,at:cell.isUnderline()?8:0})
    }
  }
  if(!scroll&&a.cursorX<Math.min(b.cols,vt.cols)&&a.cursorY<b.rows)b.showCursor(a.cursorX,a.cursorY)
}

export async function terminal(ui){
  const {boards,save,read,allowed=()=>true}=ui.services
  const pointer=read||ui.capabilities?.pointer===false?null:ui.openPointer?.()
  const links=new Map()
  let active,index=0,notice='',scroll=0,full=false,revision=0,filter=''
  let previous
  const flush=(context=active||'list')=>{
    const layout=[context,ui.cols,ui.rows,full,filter,index]
    if(!previous||layout.some((v,i)=>v!==previous[i]))revision++
    previous=layout
    if(pointer)pointer.flush(revision);else ui.flush()
  }
  async function input(ms){
    const {cols,rows}=ui
    const e=read?await read(ms):pointer?await pointer.read(ms):await ui.key(ms)
    if(e?.action&&(cols!==ui.cols||rows!==ui.rows||e.revision!=null&&e.revision!==revision))return {name:'resize'}
    return e?.key??e
  }
  function bar(y,text,fg=0,bg=11){
    ui.screen.fill(0,y,ui.cols,1,' ',{bg})
    ui.screen.put(0,y,truncate(text,ui.cols),{fg,bg})
  }
  async function ask(label,value='',secret=false){
    for(;;){
      bar(ui.rows-1,(label+' > '+(secret?'*'.repeat(value.length):value)+'_').slice(-ui.cols))
      flush(label)
      const k=await input()
      if(k?.name==='escape')return null
      if(k?.name==='enter')return secret?value:value.trim()
      if(k?.name==='backspace')value=value.slice(0,-1)
      if(k?.name==='char'&&value.length<256&&/^[ -~]$/.test(k.ch))value+=k.ch
    }
  }
  async function add(){
    const name=await ask('Board name')
    if(!name)return
    const protocol=(await ask('Protocol: ssh or telnet'))?.toLowerCase()
    if(!protocol)return
    const host=await ask('Host')
    if(!host)return
    const port=await ask('Port (blank for default)')
    if(port===null)return
    const encoding=await ask('Encoding: cp437 or utf8 (blank for default)')
    if(encoding===null)return
    const pin=protocol==='ssh'?await ask('Verified host fingerprint SHA256:...'):undefined
    if(pin===null)return
    const item=profile({name,protocol,host,port:port?Number(port):undefined,encoding:encoding||undefined,pin})
    await save([...boards,item])
    boards.push(item);filter='';index=boards.length-1
  }
  function drop(item){
    links.get(item)?.dispose()
    links.delete(item)
    if(active===item)active=null
  }
  async function dial(item){
    if(!item)return
    if(links.get(item)?.closed)drop(item)
    if(!links.has(item)){
      if(links.size>=4){notice='Close a session first (D)';return}
      let login
      if(item.protocol==='ssh'){
        const username=await ask('SSH username')
        if(!username)return
        const password=await ask('SSH password','',true)
        if(password===null)return
        login={username,password}
      }else if((await ask('Telnet is unencrypted. Connect? Y/N'))?.toUpperCase()!=='Y')return
      if(!allowed(item))throw Error('Access changed')
      links.set(item,new Link(item,ui.cols,Math.max(1,ui.rows-1),login))
    }
    active=item;scroll=0;full=false;links.get(item).dirty=true
  }
  try{
    while(true){
      const {screen:b,cols:w,rows:h}=ui
      for(const item of links.keys())if(!allowed(item)){drop(item);notice='Access changed'}
      if(w<40||h<10){
        if(active)links.get(active).dirty=true
        b.clear();bar(0,'Resize to 40x10 or Q');flush()
        const k=await input()
        if(k?.ch?.toLowerCase()==='q'||k?.name==='f10')return
        continue
      }
      if(active){
        const link=links.get(active),v=link.vt
        if(link.closed)full=false
        link.resize(w,full?h:h-1)
        if(link.dirty){
          b.clear();b.hideCursor()
          scroll=Math.min(scroll,v.buffer.active.baseY)
          paint(b,v,scroll)
          if(!full)bar(h-1,link.closed?' '+link.state+' | F9 list':(' '+(scroll?'Back '+scroll:link.state).padEnd(10)+'F9 List  F10 Close  F11 Full | '+active.name),0,link.closed?12:11)
          flush();link.dirty=false
        }
        // Pace only the outer repaint. The remote profile and input stream stay independent.
        const k=await input(Math.max(40,Math.ceil(1000/Math.max(1,ui.capabilities?.maxFPS ?? 25))))
        if(!k)continue
        // Recheck after the asynchronous read. A suspended board must not
        // receive the key or mouse report that woke this caller.
        if(!allowed(active)){drop(active);notice='Access changed';continue}
        if(k.name==='resize'||k.name==='refresh'){link.dirty=true;continue}
        if(k.action==='press'&&!full&&k.row===h-1){
          if(!link.closed&&k.col>=20&&k.col<31){drop(active);continue}
          if(!link.closed&&k.col>=31&&k.col<40){full=true;link.dirty=true;continue}
          active=null;continue
        }
        if(k.name==='f9'){
          active=null;continue
        }
        if(k.name==='f10'){drop(active);continue}
        if(k.name==='f11'){full=!full;link.dirty=true;continue}
        if(k.action==='wheel'||k.name==='f12'||scroll&&['up','down','pageup','pagedown','end','escape'].includes(k.name)){
          const delta=k.action?-3*k.deltaRows:({f12:h-2,up:1,down:-1,pageup:h-2,pagedown:2-h,end:-Infinity,escape:-Infinity})[k.name]
          scroll=Math.max(0,Math.min(v.buffer.active.baseY,scroll+delta))
          link.dirty=true;continue
        }
        if(scroll||link.closed)continue
        if(k.action){
          if(link.sgr&&v.modes.mouseTrackingMode!=='none'&&k.row<v.rows&&['press','release'].includes(k.action))
            link.send('\x1b[<'+k.button+';'+(k.col+1)+';'+(k.row+1)+(k.action==='press'?'M':'m'))
        }else link.send(encode(k,v.modes.applicationCursorKeysMode))
        continue
      }
      const list=boards.filter(p=>p.name.toLowerCase().includes(filter.toLowerCase()))
      index=Math.max(0,Math.min(index,list.length-1))
      const height=h-6,top=Math.max(0,index-height+1),item=list[index]
      b.clear();b.hideCursor()
      bar(0,' TAF / TERMINAL     BBS DIRECTORY     '+links.size+'/4 sessions')
      bar(1,' '+(filter?'Search: '+filter:'Select a board to connect or resume'),15,4)
      b.put(1,2,'  LINK     BOARD                   STATUS',{fg:11})
      list.slice(top,top+height).forEach((p,i)=>{
        const on=i+top===index
        bar(i+3,' '+(on?'> ':'  ')+p.protocol.toUpperCase().padEnd(9)+p.name.slice(0,22).padEnd(24)+(links.get(p)?.state||p.encoding),on?0:15,on?14:0)
      })
      if(!list.length)b.put(1,4,filter?'No match. Press Esc to clear.':save?'A  Add your first BBS':'No approved boards configured',{fg:14})
      bar(h-3,' '+(item?item.host+':'+item.port+'  /  '+item.encoding:''),11,0)
      bar(h-2,' '+(notice||'F9 directory   F10 hang up   F12 scrollback'),15,4)
      const buttons=save?['Dial','Find','Add','Remove','Hang up','Quit']:['Dial','Find','Hang up','Quit']
      const step=Math.floor(w/buttons.length)
      buttons.forEach((s,i)=>b.put(i*step,h-1,s.slice(0,step).padEnd(step),{fg:0,bg:i%2?7:11}))
      flush()
      const k=await input(links.size?500:undefined)
      if(!k)continue
      let c=k.ch?.toLowerCase()||k.name
      if(k.action==='wheel')c=k.deltaRows>0?'down':'up'
      else if(k.action==='press'&&k.button===0){
        if(k.row===h-1)c=({Dial:'enter',Find:'/',Add:'a',Remove:'x','Hang up':'d',Quit:'q'})[buttons[Math.floor(k.col/step)]]
        else if(k.row>=3&&k.row<h-3&&list[top+k.row-3]){
          const next=top+k.row-3
          if(index!==next){index=next;continue}
          c='enter'
        }
      }
      if(!c||c==='refresh'||c==='resize')continue
      notice=''
      if(c==='q'||c==='f10'||c==='escape'&&!filter)return
      if(c==='escape'){filter='';index=0}
      const move={down:1,up:-1,pageup:-height,pagedown:height,home:-Infinity,end:Infinity}[c]
      if(move)index+=move
      try{
        if(c==='/'){filter=await ask('Find',filter)??filter;index=0}
        if(c==='a'&&save)await add()
        if(c==='enter')await dial(item)
        if(c==='d')drop(item)
        if(c==='x'&&item&&save&&await ask('Remove? Type YES')==='YES'){
          await save(boards.filter(p=>p!==item))
          drop(item);boards.splice(boards.indexOf(item),1)
        }
      }catch{notice='Check the profile, fingerprint or permissions'}
    }
  }finally{for(const item of links.keys())drop(item);pointer?.close()}
}
