import { Body, Controller, Delete, Get, Header, Param, Post, Put, Query } from '@nestjs/common'
import { PluginsService } from './plugins.js'

@Controller('api/plugins')
export class PluginsApi {
  constructor(private readonly plugins: PluginsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Query('repo') repo?: string) {
    return this.plugins.list(repo)
  }

  @Post('install-template')
  installTemplate(@Body() body: unknown) {
    return this.plugins.installTemplate(body)
  }

  @Put(':name')
  save(@Param('name') name: string, @Body() body: unknown) {
    return this.plugins.saveUserPlugin(name, body)
  }

  @Post(':name/toggle')
  toggle(@Param('name') name: string, @Body() body: unknown) {
    return this.plugins.toggle(name, body)
  }

  @Post(':name/test')
  test(@Param('name') name: string, @Body() body: unknown) {
    return this.plugins.testPlugin(name, body)
  }

  @Delete(':name')
  remove(@Param('name') name: string, @Query('repo') repo?: string) {
    return this.plugins.deleteUserPlugin(name, repo)
  }
}
