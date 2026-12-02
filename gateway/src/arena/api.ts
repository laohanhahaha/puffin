import { Body, Controller, Get, Header, Param, Post } from '@nestjs/common'
import { ArenaService } from './arena.js'

@Controller('api/arenas')
export class ArenaApi {
  constructor(private readonly arena: ArenaService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list() {
    return this.arena.list()
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  create(@Body() body: unknown) {
    return this.arena.create(body)
  }

  @Post(':id/select')
  @Header('Cache-Control', 'no-store')
  selectWinner(@Param('id') id: string, @Body() body: unknown) {
    return this.arena.selectWinner(id, body)
  }
}
