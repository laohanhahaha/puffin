import { Body, Controller, Delete, Get, Header, Param, Post, Put } from '@nestjs/common'
import { Models } from './models.js'

@Controller('api/models')
export class ModelsApi {
  constructor(private readonly models: Models) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list() {
    return this.models.list()
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  create(@Body() body: unknown) {
    return this.models.create(body)
  }

  @Post('default')
  @Header('Cache-Control', 'no-store')
  setDefault(@Body() body: unknown) {
    return this.models.setDefault(body)
  }

  @Put(':id')
  @Header('Cache-Control', 'no-store')
  update(@Param('id') id: string, @Body() body: unknown) {
    return this.models.update(id, body)
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  remove(@Param('id') id: string) {
    return this.models.remove(id)
  }
}
