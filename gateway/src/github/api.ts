import { Controller, Get, Header, Post, Query } from '@nestjs/common'
import { GitHubAuthService } from './auth.js'
import { GitHubRadar } from './radar.js'
import { GitHubRepos } from './repos.js'

@Controller('api/github')
export class GitHubApi {
  constructor(
    private readonly auth: GitHubAuthService,
    private readonly repos: GitHubRepos,
    private readonly radar: GitHubRadar,
  ) {}
  @Post('auth/start') @Header('Cache-Control', 'no-store') start() { return this.auth.start() }
  @Get('auth/status') @Header('Cache-Control', 'no-store') async status() {
    try { await this.auth.getValidToken() } catch { /* expired state is safe to return */ }
    return this.auth.status()
  }
  @Post('auth/logout') logout() { return this.auth.logout() }
  @Post('repos/sync') sync() { return this.repos.sync() }
  @Get('radar') @Header('Cache-Control', 'no-store') getRadar(@Query('repo') repo: string) {
    return this.radar.summary(repo)
  }
  @Get('issue') @Header('Cache-Control', 'no-store') getIssue(@Query('repo') repo: string, @Query('number') number: string) {
    return this.radar.issueDetail(repo, number)
  }
}
