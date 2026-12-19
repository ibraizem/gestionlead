import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module.js';

const moduleDir = dirname(fileURLToPath(import.meta.url));

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableShutdownHooks();
  app.set('trust proxy', 1);
  app.setGlobalPrefix('api');
  app.enableCors({
    origin: process.env.WEB_ORIGIN ? process.env.WEB_ORIGIN : true,
    credentials: true,
  });

  const webDistPath = resolve(moduleDir, '../../web/dist');
  if (existsSync(webDistPath)) {
    app.useStaticAssets(webDistPath, { index: false });
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (
        (req.method !== 'GET' && req.method !== 'HEAD') ||
        req.path.startsWith('/api') ||
        req.path.startsWith('/socket.io')
      ) {
        return next();
      }
      const indexFile = join(webDistPath, 'index.html');
      if (existsSync(indexFile)) {
        return res.sendFile(indexFile);
      }
      return next();
    });
  }

  const port = Number(process.env.API_PORT || 3000);
  await app.listen(port, '0.0.0.0');
}

await bootstrap();
