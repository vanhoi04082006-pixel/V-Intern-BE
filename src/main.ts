import 'reflect-metadata';
import { Logger, ValidationPipe, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { appConfig } from './config/configuration';
import { normalizeBodyParserError } from './common/filters/global-exception.filter';
import { requestAdmission } from './common/request-admission';
import { processHttpMetrics } from './common/http-metrics';
import type { Server } from 'node:http';

async function bootstrap(): Promise<void> {
  // Fail-fast secret/config validation — BEFORE any Nest wiring.
  const config = appConfig(process.env);

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    logger: ['error', 'warn', 'log'],
  });
  app.set('trust proxy', config.trustProxyHops);
  app.enableShutdownHooks();
  app.use(processHttpMetrics.middleware);
  app.use(requestAdmission(process.env));
  app.useBodyParser('json', { limit: '1mb' });
  app.use(normalizeBodyParserError);

  app.use(helmet()); // cookie-parser + the global exception filter now live in AppModule (e2e parity)

  // CORS: explicit allowlist + credentials (wildcard + credentials is forbidden).
  app.enableCors({
    origin: config.corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: ['X-Speech-Job-Id', 'X-Speech-Prompt-Hash', 'X-Speech-Generation', 'X-Speech-Room-Version', 'Content-Encoding'],
  });

  // /api/v1 via global prefix + URI versioning.
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  // DTO validation: whitelist + forbid unknown + transform (spec 22).
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('V-Intern API')
    .setDescription(
      'V-INTERN learning platform: sequential recruitment chat, versioned project libraries, owned sessions, AI draft/publish, task submissions, per-user GitHub OAuth, immutable code evidence, instructor approval and final review decisions. AI proposals never replace backend authorization or final instructor decisions. Includes performance, report snapshots/PDF/XLSX, KPI, virtual salary and certificate verification. Bearer JWT; rotating HttpOnly refresh cookie at /api/v1/auth.',
    )
    .setVersion('2.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, swaggerConfig));

  const bindHost = process.env.BIND_HOST?.trim();
  const requestMs=Number(process.env.API_REQUEST_TIMEOUT_MS??30000),headersMs=Number(process.env.API_HEADERS_TIMEOUT_MS??10000);
  if(!Number.isSafeInteger(requestMs)||requestMs<1000||requestMs>600000||!Number.isSafeInteger(headersMs)||headersMs<1000||headersMs>requestMs)throw Error('Invalid HTTP transport timeout configuration.');
  const server=app.getHttpServer() as Server;server.requestTimeout=requestMs;server.headersTimeout=headersMs;
  processHttpMetrics.attachServer(server);
  if (bindHost) await app.listen(config.port, bindHost);
  else await app.listen(config.port);
  new Logger('Bootstrap').log(`V-Intern API listening on :${config.port} (env=${config.env}) — Swagger at /api/docs`);
}

void bootstrap();
