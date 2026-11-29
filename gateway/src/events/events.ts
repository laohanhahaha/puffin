import { snapshot } from '../state.js'
import { Controller, Get, Res } from '@nestjs/common'
import type { Response } from 'express'
import { Projects } from '../project/projects.js'
import { Runs } from '../run/runs.js'
import type { Run } from '../run/model.js'

@Controller('api')
export class Events {
  constructor(private readonly projects: Projects, private readonly runs: Runs) {}
  @Get('events') stream(@Res() res: Response) {
    const state = snapshot(this.projects, this.runs)
    res.set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform'}).flushHeaders()
    const send = (type:string, data:unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`)
    const update = (run: Run) => { send('run',run) }
    const repos = () => send('repos',{repos:this.projects.repos(), allowlist:this.projects.allowlist})
    this.projects.changes.on('repos',repos)
    send('state',state)
    const workflow = (instance:unknown) => send('workflow',instance)
    this.runs.events.on('workflow',workflow)
    this.runs.events.on('run',update)
    const ping = setInterval(() => res.write(': ping\n\n'),15000)
    res.once('close',() => { clearInterval(ping); this.projects.changes.off('repos',repos); this.runs.events.off('run',update); this.runs.events.off('workflow',workflow) })
  }
}
