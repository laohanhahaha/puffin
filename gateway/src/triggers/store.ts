import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface PollState {since:string; seen:string[]; etags:Record<string,string>; lastRun?:string; lastPoll?:number; error?:string}

export class TriggerStore {
  private readonly file:string
  private readonly projects:Record<string,PollState>

  constructor(home:string) {
    this.file = join(home, 'gateway', 'triggers.json')
    this.projects = existsSync(this.file) ? JSON.parse(readFileSync(this.file,'utf8')) : {}
  }
  forProject(id:string, start:string):PollState {
    return this.projects[id] ??= {since:start, seen:[], etags:{}}
  }
  claim(state:PollState, key:string) {
    if (state.seen.includes(key)) return false
    state.seen = [...state.seen.slice(-999), key]
    this.save()
    return true
  }
  save() {
    mkdirSync(dirname(this.file), {recursive:true})
    writeFileSync(this.file+'.tmp',JSON.stringify(this.projects),'utf8')
    renameSync(this.file+'.tmp',this.file)
  }
}
