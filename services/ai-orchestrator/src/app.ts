import 'reflect-metadata';

import type { INestApplication, LogLevel } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { OpenAPIObject } from '@nestjs/swagger';
import { configureApp } from '@sinaliza/service-kit';

import { AppModule, type AppOptions } from './app.module.js';
import type { OrchestratorConfig } from './config.js';

export const DOCS = {
  title: 'Sinaliza · ai-orchestrator',
  description:
    'Gestão do cluster Kubernetes em linguagem natural, só para administradores. Cada pedido é interpretado por um modelo de linguagem, validado contra um esquema e pelas políticas, testado em dry-run e só aplicado depois de confirmado. Tudo fica na auditoria.',
};

/** Builds the HTTP app (used by main.ts, the OpenAPI export and the e2e tests). */
export async function createApp(
  config: OrchestratorConfig,
  logger?: LogLevel[],
  options: AppOptions = {},
): Promise<{ app: INestApplication; document: OpenAPIObject }> {
  const app = await NestFactory.create<NestExpressApplication>(
    await AppModule.forRoot(config, options),
    logger ? { logger } : {},
  );
  const document = configureApp(app, DOCS);
  return { app, document };
}
