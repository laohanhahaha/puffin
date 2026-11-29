import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { FlowNode, Definition } from './contract.js'
import type { Mode } from '../run/model.js'

const identifier=/^[a-z0-9][a-z0-9-]{0,39}$/
export function object(value:unknown): value is Record<string, unknown> {
  return value!==null && typeof value==='object' && !Array.isArray(value)
}
function requireFields(value:Record<string,unknown>, keys:string[]) {
  if(Object.keys(value).some(key=>!keys.includes(key))) throw Error('包含未知字段')
}
function text(value:unknown, limit:number) {
  if(typeof value!=='string' || !value.trim() || value.length>limit) throw Error(`字段需要 1 至 ${limit} 字的文本`)
  return value
}
export function expand(template:string, resolve:(key:string)=>string, limit:number) {
  // Parse the trusted template once. Substitutions are literal strings, never another template.
  let result='',offset=0
  for(const match of template.matchAll(/{{|}}/g)) {
    if(match.index<offset) continue
    if(match[0]==='}}') throw Error('模板括号不匹配')
    const end=template.indexOf('}}',match.index+2)
    if(end<0) throw Error('模板变量缺少结束括号')
    const key=template.slice(match.index+2,end).trim()
    result+=template.slice(offset,match.index)+resolve(key)
    if(result.length>limit) throw Error('模板展开后的内容超长')
    offset=end+2
  }
  result+=template.slice(offset)
  if(result.length>limit) throw Error('模板展开后的内容超长')
  return result
}
export function definition(raw:unknown, filename:string):Definition {
  if(!object(raw) || raw.name!==filename || !identifier.test(filename)) throw Error('流程名称无效')
  requireFields(raw,['name','description','inputs','nodes'])
  const description=text(raw.description,500)
  if(!object(raw.inputs) || Object.keys(raw.inputs).length>5) throw Error('最多允许 5 个字符串输入')
  const inputs:Definition['inputs']=Object.create(null)
  for(const [key,value] of Object.entries(raw.inputs)) {
    if(!identifier.test(key) || !object(value) || typeof value.maxLength!=='number' || !Number.isSafeInteger(value.maxLength) || value.maxLength<1 || value.maxLength>4000) throw Error('输入定义无效')
    requireFields(value,['maxLength']); inputs[key]={maxLength:value.maxLength}
  }
  if(!Array.isArray(raw.nodes) || !raw.nodes.length || raw.nodes.length>10) throw Error('流程需要 1 至 10 个节点')
  const nodes:FlowNode[]=[]
  const known=(key:string)=>{
    const [kind,id,field,...rest]=key.split('.')
    if(!rest.length && ((kind==='inputs' && field===undefined && Object.hasOwn(inputs,id)) ||
      (kind==='nodes' && nodes.some(n=>n.id===id) && ['status','runId','prUrl','prNumber','branch'].includes(field)))) return ''
    throw Error('模板包含未知变量或引用了后续节点')
  }
  const template=(value:unknown,max:number)=>{const result=text(value,16000);expand(result,known,max);return result}
  for(const value of raw.nodes) {
    if(!object(value) || typeof value.id!=='string' || !identifier.test(value.id) || nodes.some(n=>n.id===value.id)) throw Error('节点名称无效或重复')
    const id=value.id
    if(value.type==='approval') {
      requireFields(value,['id','type','title']);nodes.push({id,type:'approval',title:template(value.title,2000)});continue
    }
    if(value.type!=='agent' || (typeof value.approvalMode!=='string' || !['ask','auto','never'].includes(value.approvalMode)) || (value.publish!==undefined && typeof value.publish!=='boolean')) throw Error('agent 节点设置无效')
    const continueWhen=value.continueWhen ?? 'delivered'
    if(continueWhen!=='finished' && continueWhen!=='delivered') throw Error('continueWhen 无效')
    const shared={id,type:'agent' as const,approvalMode:value.approvalMode as Mode,publish:value.publish===true,continueWhen} as const
    const keys=['id','type','mode','approvalMode','publish','continueWhen']
    if(value.mode==='run') {
      requireFields(value,[...keys,'task']);nodes.push({...shared,mode:'run',task:template(value.task,4000)})
    } else if(value.mode==='follow_up' && typeof value.of==='string' && nodes.some(n=>n.id===value.of && n.type==='agent')) {
      requireFields(value,[...keys,'of','note']);nodes.push({...shared,mode:'follow_up',of:value.of,note:value.note===undefined?'':template(value.note,2000)})
    } else throw Error('agent 模式或 of 引用无效')
  }
  return {name:filename,description,inputs,nodes}
}
export function loadDefinitions(home:string) {
  const dir=join(home,'workflows'), definitions=new Map<string,Definition>(), errors:{file:string;message:string}[]=[]
  if(existsSync(dir)) for(const file of readdirSync(dir).filter(f=>f.endsWith('.json')).sort()) {
    try {
      const path=join(dir,file)
      if(realpathSync(path)!==path || !statSync(path).isFile() || statSync(path).size>131072) throw Error('流程文件路径或大小无效')
      const name=file.slice(0,-5);definitions.set(name,definition(JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,'')),name))
    } catch(error) {
      const message=error instanceof SyntaxError?'JSON 格式错误':(error as Error).message
      console.warn(`流程定义 ${file} 加载失败：${message}`);errors.push({file,message})
    }
  }
  return {definitions,errors}
}
