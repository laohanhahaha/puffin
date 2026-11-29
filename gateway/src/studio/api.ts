import { Body, Controller, Delete, Get, Header, Param, Post, Put, Query } from '@nestjs/common'
import { StudioService } from './studio.js'

@Controller('api/studio')
export class StudioApi {
  constructor(private readonly studio: StudioService) {}

  @Get('ci-failures')
  @Header('Cache-Control', 'no-store')
  ciFailures(@Query('repo') repo: string) {
    return this.studio.ciFailures(repo)
  }

  @Get('ci-diagnosis')
  @Header('Cache-Control', 'no-store')
  ciDiagnosis(@Query('repo') repo: string, @Query('runId') runId: string) {
    return this.studio.ciDiagnosis(repo, runId)
  }

  @Get('knowledge')
  @Header('Cache-Control', 'no-store')
  knowledge(@Query('repo') repo: string) {
    return this.studio.getKnowledge(repo)
  }

  @Put('memory')
  saveMemory(@Body() body: unknown) {
    return this.studio.saveMemory(body)
  }

  @Put('skills')
  saveSkill(@Body() body: unknown) {
    return this.studio.saveUserSkill(body)
  }

  @Delete('skills/:name')
  deleteSkill(@Param('name') name: string) {
    return this.studio.deleteUserSkill(name)
  }

  @Post('release-notes')
  releaseNotes(@Body() body: unknown) {
    return this.studio.releaseNotes(body)
  }
}
