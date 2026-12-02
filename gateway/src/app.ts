import { GitHubApi } from './github/api.js'
import { GitHubRadar } from './github/radar.js'
import { GitHubRepos } from './github/repos.js'
import { GitHubAuthService } from './github/auth.js'
import { ArenaApi } from './arena/api.js'
import { ArenaService } from './arena/arena.js'
import { FleetApi } from './fleet/api.js'
import { FleetService } from './fleet/fleet.js'
import { StudioApi } from './studio/api.js'
import { StudioService } from './studio/studio.js'
import { ModelsApi } from './models/api.js'
import { Models } from './models/models.js'
import { PluginsApi } from './plugins/api.js'
import { PluginsService } from './plugins/plugins.js'
import { Workflows } from './workflows/workflows.js'
import { WorkflowApi } from './workflows/api.js'
import { MetricsApi } from './observability/api.js'
import { Triggers } from './triggers/triggers.js'
import { runtimeSettings, snapshot } from './state.js'
import { Body, Controller, Get, Header, Module, Optional, Param, Post } from '@nestjs/common'
import { ApprovalApi, Approvals } from './approval/approvals.js'
import { Events } from './events/events.js'
import { Projects } from './project/projects.js'
import { Runner } from './run/runner.js'
import { LocalOpener } from './run/open-local.js'
import { Runs } from './run/runs.js'
import type { Input } from './run/model.js'

@Controller('api')
export class Api {
  constructor(
    private readonly projects: Projects,
    private readonly runs: Runs,
    @Optional() private readonly models?: Models,
    @Optional() private readonly opener?: LocalOpener,
  ) {}
  @Get('state') state() {
    return snapshot(this.projects, this.runs)
  }
  @Get('settings') @Header('Cache-Control', 'no-store') settings() {
    return runtimeSettings(this.projects, this.models)
  }
  @Post('runs') create(@Body() input: Input) { return this.runs.create(input) }
  @Post('runs/:id/follow-up') followUp(@Param('id') id: string, @Body() body: unknown) { return this.runs.followUp(id, body) }
  @Post('runs/:id/resume') resume(@Param('id') id: string, @Body() body: unknown) { return this.runs.resume(id, body) }
  @Post('runs/:id/open') openLocal(@Param('id') id: string, @Body() body: unknown) {
    if (!this.opener) throw new Error('本地打开服务未初始化。')
    return this.opener.open(id, body)
  }
  @Post('runs/:id/cancel') async cancel(@Param('id') id: string) {
    await this.runs.cancel(id)
    return { ok: true }
  }
}
@Module({ controllers: [GitHubApi, ArenaApi, FleetApi, StudioApi, ModelsApi, PluginsApi, Api, Events, ApprovalApi, MetricsApi, WorkflowApi], providers: [GitHubAuthService, GitHubRepos, GitHubRadar, ArenaService, FleetService, StudioService, Models, PluginsService, Projects, Runner, Runs, LocalOpener, Approvals, Triggers, Workflows] })
export class GatewayModule {}
