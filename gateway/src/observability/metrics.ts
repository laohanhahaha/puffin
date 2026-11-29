/** Pure metric projections shared with the browser's offline demo. Milliseconds throughout. */
interface Source {
  id:string; repoId:string; status:string; createdAt:number; finishedAt?:number; parentId?:string
  phases:{id:string; startedAt?:number; finishedAt?:number; steps:number; tokens:number}[]
  steps:{kind:string; phase:string; at:number; title:string; status:string; tool?:string; durationMs?:number}[]
  approvals:{requestedAt:number; decidedAt?:number}[]
  verification?:{rounds:{n:number; purpose?:string}[]; status:string; suspicious:boolean}
  syncCheck?:{tests:string; docs:string}; team?:{children?:unknown[]}; changes?:{base_sha?:string; commit_error?:string}
  delivery?:{reason?:string}; skills?:{loaded:string[]; preloaded:string[]}
}
export interface Evidence {stopReason?:string; durationMs?:number; steps?:number; tokens?:number; publishFailed?:boolean}
export const failures = ['plan_rejected','plan_invalid','run_budget_exhausted','model_error','commit_error','verification_failed','sync_missing','publish_failed','cancelled','interrupted','other'] as const
export function classify(run:Source, evidence:Evidence) {
  const reason = evidence.stopReason
  for (const failure of failures) {
    if (failure === reason) return failure
    if (failure === 'commit_error' && (run.changes?.commit_error || reason === 'commit_failed')) return failure
    if (failure === 'verification_failed' && run.verification?.status === 'failed') return failure
    if (failure === 'sync_missing' && [run.syncCheck?.tests,run.syncCheck?.docs].includes('missing')) return failure
    if (failure === 'publish_failed' && evidence.publishFailed) return failure
    if (failure === 'cancelled' && run.status === 'cancelled') return failure
    if (failure === 'interrupted' && run.delivery?.reason?.includes('中断')) return failure
  }
  return run.status === 'failed' ? 'other' : null
}
interface Tool { name:string; calls:number; errors:number; durationMs:number }
function accumulate(tools:Map<string,Tool>, item:Tool) {
  const row = tools.get(item.name) ?? {name:item.name,calls:0,errors:0,durationMs:0}
  row.calls += item.calls; row.errors += item.errors; row.durationMs += item.durationMs
  tools.set(item.name,row)
}
export function measure(run:Source, evidence:Evidence = {}) {
  const phases = run.phases.map(p => ({id:p.id, steps:p.steps,tokens:p.tokens,
    durationMs:p.startedAt !== undefined && p.finishedAt !== undefined ? Math.max(0,p.finishedAt-p.startedAt) : null}))
  const tools = new Map<string,Tool>()
  for (const step of run.steps) if (step.kind === 'tool' && step.tool) {
    accumulate(tools,{name:step.tool,calls:1,errors:Number(step.status==='error' || step.status==='blocked'),durationMs:step.durationMs ?? 0})
  }
  return {id:run.id, repoId:run.repoId, parentId:run.parentId, createdAt:run.createdAt,status:run.status,
    durationMs:evidence.durationMs ?? (run.finishedAt === undefined ? null : Math.max(0,run.finishedAt-run.createdAt)),
    steps:evidence.steps ?? phases.reduce((n,p)=>n+p.steps,0), tokens:evidence.tokens ?? phases.reduce((n,p)=>n+p.tokens,0), phases,
    tools:[...tools.values()],fixRounds:run.verification?.rounds.filter(r=>r.purpose==='fix' || (!r.purpose && r.n>0)).length ?? 0,
    suspicious:run.verification?.suspicious ?? false, sync:run.syncCheck ?? null, children:run.team?.children?.length ?? 0,
    approvals:run.approvals.length, approvalWaitMs:run.approvals.reduce((n,a)=>n+(a.decidedAt===undefined?0:Math.max(0,a.decidedAt-a.requestedAt)),0),
    skills:[...new Set([...(run.skills?.loaded ?? []),...(run.skills?.preloaded ?? [])])], failure:classify(run,evidence)}
}
export type Metrics = ReturnType<typeof measure>
export type Range = '7d'|'30d'|'all'
function distribution(values:number[]) {
  if (!values.length) return {median:null,p90:null}
  const sorted = values.sort((a,b)=>a-b)
  function percentile(fraction:number) {
    const i=(sorted.length-1)*fraction
    return sorted[Math.floor(i)] + (sorted[Math.ceil(i)]-sorted[Math.floor(i)])*(i%1)
  }
  return {median:percentile(.5),p90:percentile(.9)}
}
export function aggregate(rows:Metrics[], range:Range, repo?:string, now=Date.now()) {
  const since=range==='all' ? -Infinity : now-(range==='7d'?7:30)*86400000
  const runs=rows.filter(r=>!r.parentId && (!repo || r.repoId===repo) && r.createdAt>=since && r.createdAt<=now)
  const statuses:Record<string,number>={}, fixes:Record<string,number>={}, reasons:Record<string,number>={}
  const days:Record<string,Record<string,number>>={}, phases=new Map<string,number[]>(), tools=new Map<string,Tool>()
  for(const row of runs) {
    const date=new Date(row.createdAt).toISOString().slice(0,10)
    const day=days[date] ??= {}
    day[row.status]=(day[row.status]??0)+1; statuses[row.status]=(statuses[row.status]??0)+1
    fixes[row.fixRounds]=(fixes[row.fixRounds]??0)+1
    if(row.failure) reasons[row.failure]=(reasons[row.failure]??0)+1
    for(const phase of row.phases) if(phase.durationMs!==null) {
      const values=phases.get(phase.id) ?? []; values.push(phase.durationMs); phases.set(phase.id,values)
    }
    for(const tool of row.tools) accumulate(tools,tool)
  }
  const terminal=runs.filter(r=>r.durationMs!==null)
  return {count:runs.length,smallSample:runs.length<5,statuses,fixes,days,
    deliveryRate:terminal.length?terminal.filter(r=>!r.failure && ['delivered','delivered_local'].includes(r.status)).length/terminal.length:null,
    tokens:distribution(terminal.map(r=>r.tokens)), durationMs:distribution(terminal.map(r=>r.durationMs!)),fixRounds:distribution(terminal.map(r=>r.fixRounds)),
    phases:[...phases].map(([id,values])=>({id,...distribution(values)})),
    failures:Object.entries(reasons).sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0])),
    slowTools:[...tools.values()].sort((a,b)=>b.durationMs-a.durationMs || a.name.localeCompare(b.name)),
    skillRuns:runs.filter(r=>r.skills.length).map(({id,skills})=>({id,skills}))}
}
