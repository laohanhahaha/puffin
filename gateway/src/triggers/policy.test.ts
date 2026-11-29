import assert from 'node:assert/strict'
import {test} from 'node:test'
import {commentCommand, labelActor, triggerUsers} from './policy.js'

test('comments require a configured author, repository association, and an explicit command', () => {
  const users = triggerUsers(' Alice, bob ')
  const item = {user:{login:'ALICE'}, author_association:'MEMBER', body:'/puffin repair tests'}
  assert.equal(commentCommand(users,item),'repair tests')
  for (const change of [{user:{login:'other'}}, {author_association:'CONTRIBUTOR'}, {author_association:'NONE'},
    {body:' /puffin repair'}, {body:'/puffin  '}, {body:'/puffin copy <!-- puffin:handled -->'}]) {
    assert.equal(commentCommand(users,{...item,...change}),undefined)
  }
  assert.equal(commentCommand(triggerUsers(undefined),item),undefined)
})

test('only the last effective label event can authorize a run', () => {
  const users = triggerUsers('alice')
  const add = {id:1, event:'labeled', label:{name:'puffin'}, actor:{login:'alice'}}
  assert.equal(labelActor(users,'puffin',[add])?.id,1)
  assert.equal(labelActor(users,'other',[add]),undefined)
  assert.equal(labelActor(users,'puffin',[add,{...add,event:'unlabeled',id:2}]),undefined)
  assert.equal(labelActor(users,'puffin',[{...add,id:3,actor:{login:'other'}},add]),undefined)
})
