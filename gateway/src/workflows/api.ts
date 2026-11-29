import { BadRequestException, Body, Controller, Get, Param, Post } from '@nestjs/common'
import { Workflows } from './workflows.js'

@Controller('api')
export class WorkflowApi {
  constructor(private readonly workflows:Workflows) {}
  @Get('workflows') definitions() {const {definitions,errors}=this.workflows.catalog;return {definitions:[...definitions.values()],errors}}
  @Post('workflows/:name/instances') start(@Param('name') name:string,@Body() body:unknown){return this.workflows.start(name,body)}
  @Get('workflow-instances') list(){return this.workflows.list()}
  @Get('workflow-instances/:id') get(@Param('id') id:string){return this.workflows.get(id)}
  @Post('workflow-instances/:id/nodes/:node/decision') decide(@Param('id') id:string,@Param('node') node:string,@Body() body:unknown){return this.workflows.decide(id,node,body)}
  @Post('workflow-instances/:id/cancel') cancel(@Param('id') id:string,@Body() body:unknown){
    if(body!==undefined && (body===null || typeof body!=='object' || Array.isArray(body) || Object.keys(body).length)) throw new BadRequestException('取消请求不接受额外字段。')
    return this.workflows.cancel(id)
  }
}
