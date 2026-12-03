import { type DynamicModule, Module } from '@nestjs/common';
import { coreProviders, JwtVerifier } from '@sinaliza/service-kit';

import { Cluster } from './cluster/cluster.js';
import { KubeCluster } from './cluster/kube.cluster.js';
import { ORCHESTRATOR_CONFIG, type OrchestratorConfig } from './config.js';
import { HealthController } from './health.controller.js';
import { InterpreterService } from './intent/interpreter.service.js';
import { LlmClient } from './llm/llm.client.js';
import { PrismaService } from './prisma.service.js';
import { RequestsController } from './requests/requests.controller.js';
import { RequestsService } from './requests/requests.service.js';

export interface AppOptions {
  /** Replaces the Kubernetes client (the e2e tests use an in-memory cluster). */
  cluster?: Cluster;
}

@Module({})
export class AppModule {
  static async forRoot(
    config: OrchestratorConfig,
    options: AppOptions = {},
  ): Promise<DynamicModule> {
    const verifier = await JwtVerifier.fromPem(config.jwtPublicKeyPem);
    return {
      module: AppModule,
      controllers: [HealthController, RequestsController],
      providers: [
        ...coreProviders(verifier),
        { provide: ORCHESTRATOR_CONFIG, useValue: config },
        options.cluster
          ? { provide: Cluster, useValue: options.cluster }
          : { provide: Cluster, useClass: KubeCluster },
        PrismaService,
        LlmClient,
        InterpreterService,
        RequestsService,
      ],
    };
  }
}
