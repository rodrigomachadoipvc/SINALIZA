import { Controller, Get, Inject } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '@sinaliza/service-kit';

import { GATEWAY_CONFIG, type GatewayConfig, SERVICE_NAMES, type ServiceName } from './config.js';

type Check = 'up' | 'down';

interface Health {
  status: 'ok';
  services: Partial<Record<ServiceName, Check>>;
}

@ApiExcludeController()
@Controller('health')
export class HealthController {
  constructor(@Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig) {}

  @Public()
  @Get()
  async check(): Promise<Health> {
    const configured = SERVICE_NAMES.flatMap((name) => {
      const url = this.config.services[name];
      return url ? [[name, url] as const] : [];
    });
    const results = await Promise.all(
      configured.map(async ([name, url]): Promise<[ServiceName, Check]> => {
        try {
          const res = await fetch(new URL('/health', url), {
            signal: AbortSignal.timeout(2000),
          });
          return [name, res.ok ? 'up' : 'down'];
        } catch {
          return [name, 'down'];
        }
      }),
    );
    // The gateway itself is up; a service that is down only affects its own routes.
    return { status: 'ok', services: Object.fromEntries(results) };
  }

  /**
   * Liveness and readiness probes (Kubernetes). The gateway is ready as soon as it answers: a
   * service that is down only affects its own routes, so it must not take the gateway out.
   */
  @Public()
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Public()
  @Get('ready')
  ready(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
