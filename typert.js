// DSH 0.2.2 host manifest. Keep the wire layer independent of the app's bundled modules.
const names = ['state', 'send', 'act', 'confirm']
const service = 'masterchat'
function codec(name, parse) {
  return { mode:'strict', typeSymbol:'dsh-masterchat#'+name, create:()=>({parse}) }
}
function object(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('需要对象参数')
  return v
}
function request(method, v) {
  object(v)
  const allowed = method==='state' ? ['rev'] : method==='send' ? ['id','text'] :
    ['id','action','workspaceId','path','team','model','text','recommend','level','continueSession']
  for (const [k,value] of Object.entries(v)) {
    if (!allowed.includes(k) || (k==='level' ? !Number.isInteger(value)||value<1||value>5 :
        ['team','recommend','continueSession'].includes(k) ? typeof value!=='boolean' :
        typeof value!=='string' || value.length>(k==='text'?12000:1024))) throw Error('参数无效：'+k)
  }
  if (method!=='state' && !/^[a-zA-Z0-9_-]{8,100}$/.test(v.id||'')) throw Error('无效任务编号')
  if ((method==='send'||v.action==='follow') && !v.text?.trim()) throw Error('消息不能为空')
  if (method==='confirm' && (!['choose','create'].includes(v.action) ||
      (v.recommend!==true && v.continueSession!==true) ||
      (v.recommend===true)!==(v.level!==undefined))) throw Error('确认选项无效')
  if (method==='act' && !['choose','create','dismiss','follow'].includes(v.action)) throw Error('无效操作')
  return v
}
export const TYPERT = {
  package:'dsh-masterchat',face:'host',schemas:[],
  invocations:names.map(method=>({
    id:'dsh-masterchat#masterchat/'+method, service, namespace:service, method,
    invocation:{kind:'direct'}, parameters:[{name:'request',wire:'request',source:'json',
      codec:codec(method+'Request',v=>request(method,v))}], result:codec(method+'Response',object)
  })),
  model:{services:[{key:service,tags:[],exportName:'MasterChat',types:[],members:names.map(name=>({
    name,kind:'method',signature:name+'(request: object): Promise<object>'
  }))}],events:[],objects:[]}
}
export default TYPERT
