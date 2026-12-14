// Static API references, NOT subscription costs or measured local performance.
// Add exact catalog IDs only; do not map floating aliases like deepseek-flash
// to dated checkpoints. Keep one benchmark suite per key across all entries.
// tps = output tokens/s, usd = USD per million output tokens, general =
// Artificial Analysis Intelligence Index (Max); optional coding/math/vision
// are task-specific points (higher is better). Omit unknown measurements.
export const profiles = {
  'codex/gpt-6.3-astra': {
    source:'https://artificialanalysis.ai/models/gpt-6-3-astra', date:'2026-12-14',
    capabilities:['general','coding','math'], tps:60, usd:40, general:64,
  },
  'codex/gpt-6.2-sol': {
    source:'https://artificialanalysis.ai/models/gpt-6-2-sol', date:'2026-12-14',
    capabilities:['general','coding','math','vision'], tps:62, usd:10, general:57,
  },
}

function needs(text) {
  const required = []
  if (/看图|读图|分析截图|识别图片|\b(ocr|screenshot)\b/i.test(text)) required.push('vision')
  if (/代码|编程|脚本|修复|重构|调试|单测|\b(code|debug|refactor|bug|python)\b/i.test(text)) required.push('coding')
  if (/数学|推导|定理|方程|\b(math|proof|equation)\b/i.test(text)) required.push('math')
  return required.length ? required : ['general']
}

const valid = n => Number.isFinite(n) && n >= 0
export function recommendModel({text='', models=[], level=3, fallback, metrics=profiles}) {
  const required = needs(text)
  const ids = [...new Set(models)].filter(id => id && metrics[id]?.available !== false &&
    required.every(k => metrics[id]?.capabilities?.includes(k) || (!metrics[id] && k==='general')))
  const keep = ids.includes(fallback) ? fallback : undefined
  const decline = why => ({model:keep, degraded:true, reason:why + (keep?'，保留原选':'，请手选模型')})
  if (!ids.length) return decline('没有已确认支持 '+required.join('+')+' 的可用模型')
  if (!Number.isInteger(level) || level<1 || level>5) return decline('档位无效')
  const warnings = []
  const rows = ids.map(model => ({...metrics[model], model})).filter(r => r.source && r.date &&
    valid(r.tps) && r.tps>0 && valid(r.usd) && (valid(r.general)||valid(r[required[0]])))
  if (rows.length<2) return decline('缺少可比的速度、单价或跑分数据')
  if (rows.length<new Set(models).size) warnings.push('仅比较能力与指标齐全的 '+rows.length+' 款')
  let key = required[0]
  if (!rows.every(r=>valid(r[key]))) {
    if (!rows.every(r=>valid(r.general))) return decline('缺少同口径跑分')
    warnings.push(key+' 专项缺失，采用综合分')
    key='general'
  }
  const performance = [10,30,50,70,90][level-1]
  const weights = {tps:(100-performance)/2, usd:(100-performance)/2, [key]:performance}
  // Min-max within the comparable set. Constant columns never break ties.
  for (const row of rows) row.score=0
  for (const [field,weight] of Object.entries(weights)) {
    const values=rows.map(r=>r[field])
    const lo=Math.min(...values), hi=Math.max(...values)
    if (hi===lo) continue
    for (const r of rows) r.score+=weight*(field==='usd'?hi-r[field]:r[field]-lo)/(hi-lo)
  }
  rows.sort((a,b)=>b.score-a.score || Number(b.model===keep)-Number(a.model===keep) || a.model.localeCompare(b.model))
  const best=rows[0]
  if (best.score===rows[1].score) warnings.push('同分，优先保留原选')
  const reason=[required.join('+')+' · '+level+'档 跑分权重 '+performance+'%', ...warnings,
    best.tps+' tok/s，$'+best.usd+'/百万输出 Token，'+key+' '+best[key]+' 分',
    'API 参考值，非账号实测 '+best.date+' '+best.source].join('；')
  return {model:best.model, reason, degraded:Boolean(warnings.length), weights}
}

// Match the complete latest request, never titles, assistant summaries or
// keyword overlap. Preserve case, whitespace within code, paths and numbers.
function requestKey(text) {
  if (typeof text!=='string') return ''
  const key=text.trim().replace(/^(?:请)?(?:继续|接着|接续|continue\b)[：:,，\s]*/i,'').replace(/。$/,'').trim()
  return (key.match(/[\p{L}\p{N}]/gu)?.length>=4 && !/^(?:上次任务|之前的任务|上次的任务|处理一下|上一个任务|please|this task)$/i.test(key)) ? key : ''
}

// sessionIds must come from the current authorized workspace; caller must
// still revalidate live permission and idleness immediately before prompt.
export function matchSession({text,workspaceId,sessionIds=[],jobs=[]}) {
  const key=requestKey(text)
  if (!workspaceId || !key || !Array.isArray(sessionIds)) return {reason:'缺少工作区或明确需求'}
  const matches=[]
  for (const sessionId of new Set(sessionIds)) {
    if (!sessionId) continue
    const history=jobs.filter(j=>j.sessionId===sessionId)
    if (!history.length || history.some(j=>j.workspaceId!==workspaceId || j.status!=='result')) continue
    if (requestKey(history.at(-1).text)===key) matches.push(sessionId)
  }
  if (matches.length!==1) return {reason:matches.length?'多个同需求会话，无法唯一确定':'没有可接续的同需求会话'}
  return {sessionId:matches[0], reason:'同工作区最近一轮完整需求一致'}
}
