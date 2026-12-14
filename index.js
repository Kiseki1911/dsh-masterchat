import {readFileSync, mkdirSync, writeFileSync, renameSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {engine} from './engine.js'
import * as router from './router.js'

export const inject=['sessionController','workspaceRegistry',...router.inject]

function localStore(ctx) {
  const dir=join(process.env.DSH_HOME?.trim()||join(homedir(),'.dsh'),'masterchat')
  const path=join(dir,'history.json')
  let pending,timer
  function flush() {
    clearTimeout(timer); timer=null
    if(!pending) return
    try {
      mkdirSync(dir,{recursive:true,mode:0o700})
      const tmp=path+'.'+process.pid+'.tmp'
      writeFileSync(tmp,JSON.stringify(pending),{mode:0o600})
      renameSync(tmp,path); pending=null
    }catch{ctx.logger.warn('MasterChat: 无法保存历史，请检查 DSH_HOME 写入权限。')}
  }
  ctx.on('dispose',flush)
  return {
    load(){
      try {
        const value=JSON.parse(readFileSync(path,'utf8'))
        if(!Array.isArray(value)||!value.every(j=>typeof j?.id==='string'&&typeof j.text==='string')) throw Error('历史文件格式异常')
        return value
      } catch(e){if(e.code==='ENOENT') return []; throw e}
    },
    save(jobs){pending=jobs;timer??=setTimeout(flush,150)}
  }
}

export function apply(ctx) {
  const core=engine(ctx,router,localStore(ctx))
  ctx.on('dispose',core.dispose)
  ctx.on('session/event',core.event)
  // Match the Cordis 4 Service tracker so the gateway's invocation remains request-scoped.
  const service={ctx,[Symbol.for('cordis.tracker')]:{associate:'masterchat',property:'ctx'}}
  service.typertRemote=Object.freeze({service,serviceKey:'masterchat',namespace:'masterchat'})
  for(const name of ['state','send','act','confirm']) service[name]=async function(request){
    if(this.ctx.invocation?.peer?.principal?.kind!=='owner') throw Error('仅限本机所有者。')
    return core[name==='confirm'?'act':name](request)
  }
  ctx.provide('masterchat',service)
}
export default {name:'masterchat',inject,apply}
