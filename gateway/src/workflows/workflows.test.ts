import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync,writeFileSync,mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { root } from '../run/fixture.js'
import { testDirectory } from '../run/test-temp.js'
import { Workflows } from './workflows.js'
import { definition,expand,loadDefinitions } from './definitions.js'
import type { Runs } from '../run/runs.js'
import type { Projects } from '../project/projects.js'
import type { Runner } from '../run/runner.js'
import { newRun,type Run } from '../run/model.js'

const sample=JSON.parse(readFileSync(join(root,'demo/workflows/fix-and-review.json'),'utf8'))
test('validate every definition independently and reject unknown or forward references',t=>{
  for(const invalid of [{...sample,name:'BAD'}, {...sample,nodes:[{id:'x',type:'exec'}]},
    {...sample,nodes:Array(11).fill(sample.nodes[0])},{...sample,nodes:[sample.nodes[2],sample.nodes[0]]},
    {...sample,nodes:[sample.nodes[0],{...sample.nodes[1],title:'{{nodes.round1.status}}'}]},
    {...sample,nodes:[{...sample.nodes[0],task:'{{inputs.unknown}}'}]},
    {...sample,nodes:[sample.nodes[0],sample.nodes[1],{...sample.nodes[2],of:'review'}]}]) assert.throws(()=>definition(invalid,'fix-and-review'))
  const home=testDirectory(t,'puffin-wf-def-'),dir=join(home,'workflows');mkdirSync(dir)
  writeFileSync(join(dir,'bad.json'),'{');writeFileSync(join(dir,'fix-and-review.json'),JSON.stringify(sample))
  const loaded=loadDefinitions(home);assert.equal(loaded.definitions.size,1);assert.equal(loaded.errors.length,1)
  assert.equal(expand('{{inputs.x}}',()=>'--force\n{{inputs.y}}',50),'--force\n{{inputs.y}}')
  assert.throws(()=>expand('xx{{inputs.x}}',()=>'aaa',4),/超长/)
})
function harness(home:string) {
  const dir=join(home,'workflows');mkdirSync(dir);writeFileSync(join(dir,'fix-and-review.json'),JSON.stringify(sample))
  const events=new EventEmitter(),entries=new Map<string,{run:Run}>(),calls:string[]=[]
  function launch(task:string){const id=`r${entries.size}`;entries.set(id,{run:{...newRun({repoId:'local/demo',task,approvalMode:'auto',publish:true},'main',10),id,status:'running'}});return {id}}
  function end(id:string,status:Run['status']){const run=entries.get(id)!.run;Object.assign(run,{status,finishedAt:Date.now()});events.emit('run',run)}
  const fake={events,entries,changed:()=>{},create:async(input:{task:string})=>{calls.push(input.task);return launch(input.task)},followUp:async(id:string)=>{calls.push(id);return launch(id)},cancel:async(id:string)=>end(id,'cancelled')}
  const make=()=>{const service=new Workflows(fake as unknown as Runs,{home} as Runner,{require:()=>({id:'local/demo'})} as unknown as Projects);service.onApplicationBootstrap();return service}
  return {make,end,entries,calls}
}
const body={repo:'local/demo',inputs:{task:'--force\n{{keep}}'}}
test('serial execution, restart during approval and completed but unconsumed run',async t=>{
  const h=harness(testDirectory(t,'puffin-wf-order-'));let service=h.make()
  const i=await service.start(sample.name,body);assert.deepEqual(h.calls,[body.inputs.task]);assert.equal(i.nodes[0].runId,'r0')
  service.onApplicationShutdown();h.end('r0','delivered');service=h.make();assert.equal(service.get(i.id).status,'waiting_approval');service.onApplicationShutdown()
  service=h.make();assert.equal(service.get(i.id).status,'waiting_approval');await service.decide(i.id,'review',{decision:'approve'});assert.deepEqual(h.calls,[body.inputs.task,'r0']);h.end('r1','delivered')
  assert.equal(service.get(i.id).status,'succeeded');assert.equal(service.get(i.id).nodes[2].runId,'r1');service.onApplicationShutdown()
})
test('observe live run after restart, reject approval and cancel live run',async t=>{
  const h=harness(testDirectory(t,'puffin-wf-stop-'));let service=h.make();const i=await service.start(sample.name,body);service.onApplicationShutdown();service=h.make();assert.equal(h.calls.length,1)
  h.end('r0','delivered');await service.decide(i.id,'review',{decision:'reject'});assert.equal(service.get(i.id).status,'failed');await assert.rejects(service.decide(i.id,'review',{decision:'approve'}))
  const next=await service.start(sample.name,body);await service.cancel(next.id);assert.equal(h.entries.get('r1')!.run.status,'cancelled');assert.equal(service.get(next.id).status,'cancelled')
  const failed=await service.start(sample.name,body);h.end('r2','delivered_local');assert.equal(failed.status,'failed');service.onApplicationShutdown()
})
