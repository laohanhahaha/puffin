import type { Run } from '../types'

export function Waterfall({run}:{run:Run}) {
  const rows=run.phases.flatMap(p=>{
    const items=run.steps.filter(s=>s.phase===p.id && s.durationMs!==undefined && (s.kind==='model' || s.kind==='tool')).map(s=>({id:s.id,label:s.tool ?? '模型调用',end:s.at,ms:s.durationMs!,phase:false}))
    if(p.finishedAt!==undefined && p.startedAt!==undefined) items.unshift({id:p.id,label:p.id,end:p.finishedAt,ms:Math.max(0,p.finishedAt-p.startedAt),phase:true})
    return items
  })
  if (!rows.length) return null
  const start=Math.min(...rows.map(r=>r.end-r.ms)), span=Math.max(1,...rows.map(r=>r.end-start))
  return <section className="waterfall"><h3>运行时间线（毫秒）</h3>{rows.map(r=><div className="waterfall-row" data-phase={r.phase} key={r.id}><span>{r.label}</span><div><i className="waterfall-bar" style={{marginLeft:`${(r.end-r.ms-start)/span*100}%`,width:`${r.ms/span*100}%`}}/></div><span>{r.ms}</span></div>)}</section>
}
