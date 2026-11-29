import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, until } from '../run/fixture.js'
import { listen } from '../main.js'
import { Runs } from '../run/runs.js'

async function stream(url:string) {
  const abort = new AbortController()
  const res = await fetch(url+'/events',{signal:abort.signal})
  assert.match(res.headers.get('content-type')!,/text\/event-stream/)
  const reader = res.body!.getReader(); let buffer=''
  return {close:()=>abort.abort(), async next(){
    while (!buffer.includes('\n\n')) {
      const part=await reader.read(); assert.ok(!part.done); buffer+=Buffer.from(part.value!).toString('utf8')
    }
    const cut=buffer.indexOf('\n\n');const [type,line]=buffer.slice(0,cut).split('\n');buffer=buffer.slice(cut+2)
    return {type:type.slice(7),data:JSON.parse(line.slice(6))}
  }}
}
test('SSE snapshot, live complete trace lines, final drain, reconnect and disk replay',{timeout:12000},async t=>{
  const f=await fixture(t,'trace');const events=await stream(f.url)
  try {
    assert.deepEqual((await events.next()).data.runs,[])
    const entry=await f.create();const update=await events.next();assert.equal(update.type,'run');assert.equal(update.data.id,entry.run.id)
    await until(()=>entry.run.steps.length);assert.equal(entry.run.steps[0].title,'开始运行')
    await until(()=>entry.run.finishedAt)
    const steps=entry.run.steps; assert.deepEqual(steps.map(s=>s.kind),['system','tool','system','system']);assert.equal(steps[1].title,'read_file 中文');assert.equal(steps.at(-1)?.title,'运行结束')
    const again=await stream(f.url);try {const state=await again.next();assert.equal(state.type,'state');assert.deepEqual(state.data.runs[0].steps,steps)} finally {again.close()}
    const restarted=await listen(0);t.after(()=>restarted.close());assert.deepEqual(restarted.get(Runs).all()[0].steps,steps)
  } finally {events.close()}
})
