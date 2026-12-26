import {readFile,mkdir,writeFile,rename} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {TerminalSession,Disconnected} from './vendor/src/session/index.js'
import {runApp} from './vendor/src/runtime/index.js'
import {stdioTransport} from './vendor/src/transport/stdio.js'
import {terminal} from './terminal.js'
import {profile} from './connection.js'

const dir=process.env.TAF_TERMINAL_HOME||join(homedir(),'.taf-terminal')
await mkdir(dir,{recursive:true,mode:0o700})
const file=join(dir,'boards.json')
const data=JSON.parse(await readFile(file,'utf8').catch(e=>{if(e.code==='ENOENT')return '[]';throw e}))
const boards=data.map(profile)
async function save(items){
  const tmp=file+'.'+process.pid
  await writeFile(tmp,JSON.stringify(items.map(profile),null,2),{mode:0o600})
  await rename(tmp,file)
}
const wire=stdioTransport({interrupt:false})
try{await runApp(new TerminalSession(wire),terminal,{boards,save})}
catch(e){if(!(e instanceof Disconnected))throw e}
finally{wire.close()}
