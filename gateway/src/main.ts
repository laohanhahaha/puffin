import 'reflect-metadata'
import { pathToFileURL } from 'node:url'
import { ArgumentsHost, Catch, HttpException, type ExceptionFilter } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { NextFunction, Request, Response } from 'express'
import { GatewayModule } from './app.js'

@Catch()
class JsonErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>()
    const status = error instanceof HttpException ? error.getStatus() : 500
    response.status(status).json({ error: error instanceof HttpException ? error.message : '网关处理请求失败。' })
  }
}
export async function listen(port = Number(process.env.PUFFIN_GATEWAY_PORT || 8787)) {
  const app = await NestFactory.create<NestExpressApplication>(GatewayModule, { bodyParser: false, logger: false })
  app.use((req: Request, res: Response, next: NextFunction) => {
    const port = req.socket.localPort
    if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(req.headers.host ?? '')) return res.status(403).json({ error: '请求的 Host 不被允许。' })
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-puffin-client'] !== 'web') return res.status(403).json({ error: '缺少有效的客户端请求头。' })
    next()
  })
  app.useBodyParser('json', { limit: '64kb' })
  app.use((_err: Error, _req: Request, res: Response, _next: NextFunction) => res.status(400).json({ error: 'JSON 请求体格式有误或超过 64KB。' }))
  app.useGlobalFilters(new JsonErrors())
  await app.listen(port, '127.0.0.1')
  return app
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) void listen().then(app => {
  console.info('Gateway', app.getHttpServer().address())
  app.enableShutdownHooks()
}).catch(err => { console.error(err); process.exitCode = 1 })
