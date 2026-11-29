import { BadRequestException, Controller, Get, NotFoundException, Param, Query } from '@nestjs/common'
import { Runs } from '../run/runs.js'
import { Projects } from '../project/projects.js'
import { aggregate } from './metrics.js'

@Controller('api')
export class MetricsApi {
  constructor(private readonly runs:Runs, private readonly projects:Projects) {}

  @Get('metrics') summary(@Query() query:Record<string,unknown>) {
    const {repo,range='all'} = query
    if (Object.keys(query).some(k=>k!=='repo' && k!=='range') || !['7d','30d','all'].includes(String(range)) || typeof range!=='string') throw new BadRequestException('指标查询参数无效。')
    if (repo !== undefined) this.projects.require(repo)
    return aggregate([...this.runs.entries.values()].map(entry=>this.runs.metrics.get(entry)),range as '7d'|'30d'|'all', repo as string|undefined)
  }

  @Get('runs/:id/metrics') detail(@Param('id') id:string, @Query() query:Record<string,unknown>) {
    if (Object.keys(query).length || !/^[\w-]+$/.test(id)) throw new BadRequestException('运行指标参数无效。')
    const entry=this.runs.entries.get(id)
    if (!entry) throw new NotFoundException('找不到这次运行。')
    return this.runs.metrics.get(entry)
  }
}
