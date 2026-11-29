import { Body, Controller, Get, Header, Post } from '@nestjs/common'
import { FleetService } from './fleet.js'

@Controller('api/fleet')
export class FleetApi {
  constructor(private readonly fleet: FleetService) {}

  @Get('health')
  @Header('Cache-Control', 'no-store')
  health() {
    return this.fleet.health()
  }

  @Get('campaigns')
  @Header('Cache-Control', 'no-store')
  campaigns() {
    return this.fleet.listCampaigns()
  }

  @Post('batch')
  batch(@Body() body: unknown) {
    return this.fleet.createBatch(body)
  }

  @Get('worktrees')
  @Header('Cache-Control', 'no-store')
  worktrees() {
    return this.fleet.listWorktrees()
  }

  @Post('worktrees/cleanup')
  cleanup(@Body() body: unknown) {
    return this.fleet.cleanupWorktrees(body)
  }
}
