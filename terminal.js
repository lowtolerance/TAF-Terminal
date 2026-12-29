import {styleBars} from './chrome.js'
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
  let active,index=0,notice='',full=false,revision=0,filter=''
  let previous
  const flush=(context=active||'list')=>{
    const layout=[context,ui.cols,ui.rows,full,filter,index,!!links.get(active)?.anchor,!!links.get(active)?.closed]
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
      const k=await input(links.size?500:undefined)
      checkLinks()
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
  function checkLinks(){
    for(const item of links.keys())if(!allowed(item)){drop(item);notice='Access changed'}
  }
  function inSlot(slot){
    for(const [item,link] of links)if(link.slot===slot)return item
  }
  function park(){
    links.get(active).parked=true
    active=null
    full=false
  }
  function resume(item){
    const link=links.get(item)
    if(!link){notice='No session in that slot';return}
    if(!allowed(item)){drop(item);notice='Access changed';return}
    active=item
    link.parked=link.activity=false
    link.dirty=true
    full=false
  }
  async function dial(item){
    if(!item)return
    if(!allowed(item)){drop(item);notice='Access changed';return}
    const previousLink=links.get(item)
    if(!previousLink||previousLink.closed){
      if(!previousLink&&links.size>=4){notice='Close a session first (D)';return}
      let login
      if(item.protocol==='ssh'){
        const username=await ask('SSH username')
        if(!username)return
        const password=await ask('SSH password','',true)
        if(password===null)return
        login={username,password}
      }else if((await ask('Telnet is unencrypted. Connect? Y/N'))?.toUpperCase()!=='Y')return
      if(!allowed(item)||links.get(item)!==previousLink){drop(item);notice='Access changed';return}
      // Retain a disconnected screen until the caller confirms the new dial.
      const link=new Link(item,ui.cols,Math.max(1,ui.rows-1),login)
      link.slot=previousLink?.slot??[1,2,3,4].find(n=>!inSlot(n))
      previousLink?.dispose()
      links.set(item,link)
    }
    resume(item)
  }
  try{
    while(true){
      const {screen:b,cols:w,rows:h}=ui
      checkLinks()
      if(w<40||h<10){
        if(active)links.get(active).dirty=true
        b.clear();bar(0,'Q exit / 40x10');flush()
        const k=await input(links.size?500:undefined)
        if(k?.ch?.toLowerCase()==='q'||k?.name==='f10')return
        continue
      }
      if(active){
        const link=links.get(active),v=link.vt
        if(link.closed)full=false
        link.resize(w,full?h:h-1)
        const scroll=link.scroll
        const status=' '+link.slot+' '+(link.anchor?'Back '+scroll:link.state).padEnd(10)
        const list='F9 List ',close='F10 Close ',expand='F11 Full'
        if(link.dirty){
          b.clear();b.hideCursor()
          paint(b,v,scroll)
          if(!full)bar(h-1,link.closed?' '+link.state+' | F9 List':status+list+close+expand+' | '+active.name,0,link.closed?12:11)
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
          if(k.button!==0)continue
          const x=k.col-status.length-list.length
          if(link.closed||x<0)park()
          else if(x<close.length)drop(active)
          else if(x<close.length+expand.length){full=true;link.dirty=true}
          continue
        }
        if(k.name==='f9'){park();continue}
        if(k.name==='f10'){drop(active);continue}
        if(k.name==='f11'){full=!full;link.dirty=true;continue}
        if(k.action==='wheel'||k.name==='f12'||link.anchor&&['up','down','pageup','pagedown','end','escape'].includes(k.name)){
          const delta=k.action?-3*k.deltaRows:({f12:h-2,up:1,down:-1,pageup:h-2,pagedown:2-h,end:-Infinity,escape:-Infinity})[k.name]
          link.moveHistory(delta)
          continue
        }
        if(link.anchor||link.closed)continue
        if(k.action){
          if(link.sgr&&v.modes.mouseTrackingMode!=='none'&&k.row<v.rows&&['press','release'].includes(k.action))
            link.send('\x1b[<'+k.button+';'+(k.col+1)+';'+(k.row+1)+(k.action==='press'?'M':'m'))
        }else link.send(encode(k,v.modes.applicationCursorKeysMode))
        continue
      }
      const query=filter.toLowerCase()
      const list=boards.filter(p=>[p.name,p.host,p.protocol].some(value=>value.toLowerCase().includes(query)))
      index=Math.max(0,Math.min(index,list.length-1))
      const height=h-6,top=Math.max(0,index-height+1),item=list[index]
      b.clear();b.hideCursor()
      bar(0,' TAF / TERMINAL   BBS DIRECTORY   '+links.size+'/4')
      bar(1,' '+(filter?'Search: '+filter:links.size?'1-4 Resume    * New output    / Find':'Select a board to connect or resume'),15,4)
      const statusWidth=Math.min(26,Math.floor(w/(w<60?4:3)))
      const nameWidth=Math.min(49,w-12-statusWidth)
      bar(2,'  #  LINK   '+'BOARD'.padEnd(nameWidth)+'STATUS',11,0)
      list.slice(top,top+height).forEach((p,i)=>{
        const on=i+top===index,link=links.get(p)
        const slot=link?link.slot+(link.activity?'*':' '):'  '
        const state=link?(link.anchor&&!link.closed?'Back '+link.scroll:link.state):p.encoding
        bar(i+3,(on?'> ':'  ')+slot+' '+p.protocol.toUpperCase().padEnd(7)+
          p.name.slice(0,nameWidth-1).padEnd(nameWidth)+state,on?0:link?.activity?11:15,on?14:0)
      })
      if(!list.length)b.put(1,4,filter?'No match. Press Esc to clear.':save?'A  Add your first BBS':'No approved boards configured',{fg:14})
      bar(h-3,' '+(item?item.host+':'+item.port+'  /  '+item.encoding:''),11,0)
      bar(h-2,' '+(notice||'F9 directory   F10 hang up   F12 scrollback'),15,4)
      const buttons=save?['Dial','Find','Add','Remove','Hang up','Quit']:['Dial','Find','Hang up','Quit']
      const step=Math.floor(w/buttons.length)
      buttons.forEach((s,i)=>b.put(i*step,h-1,s.slice(0,step).padEnd(step),{fg:0,bg:i%2?7:11}))
      styleBars(ui, [0,1,h-1])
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
        if(/^[1-4]$/.test(c)){
          // A slot can only select an existing session. Nothing here dials
          // a board, repeats credentials, or bypasses Telnet confirmation.
          const target=inSlot(Number(c))
          resume(target)
          if(active){filter='';index=boards.indexOf(active)}
        }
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
