import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from '../run/fixture.js'
import { listen } from '../main.js'

test('workflow API requires client header, validates start and one-time decision',async t=>{
  const f=await fixture(t,'changed');const dir=join(f.home,'workflows');mkdirSync(dir)
  writeFileSync(join(dir,'gate.json'),JSON.stringify({name:'gate',description:'Approval',inputs:{task:{maxLength:12}},nodes:[{type:'approval',id:'gate',title:'{{inputs.task}}'}]}))
  const app=await listen(0);t.after(()=>app.close());const addr=app.getHttpServer().address();assert.ok(addr && typeof addr==='object')
  const base=`http://127.0.0.1:${addr.port}/api`,body={repo:f.input.repoId,inputs:{task:'review'}}
  const post=(path:string,data:unknown)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-Puffin-Client':'web'},body:JSON.stringify(data)})
  const endpoint='/workflows/gate/instances';assert.equal((await fetch(base+endpoint,{method:'POST'})).status,403)
  assert.equal((await post(endpoint,{...body,inputs:{task:'x'.repeat(13)}})).status,400)
  assert.equal((await post('/workflows/absent/instances',body)).status,404)
  const created=await post(endpoint,body);assert.equal(created.status,201);const {id}=await created.json()
  const step=`/workflow-instances/${id}/nodes/gate/decision`;assert.equal((await post(step,{decision:'maybe'})).status,400)
  assert.equal((await post(step,{decision:'approve'})).status,201);assert.equal((await post(step,{decision:'reject'})).status,409)
})
