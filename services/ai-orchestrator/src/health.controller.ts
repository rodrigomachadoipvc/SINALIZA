import { Controller, Get, HttpException, HttpStatus } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@sinaliza/service-kit';

import { Cluster } from './cluster/cluster.js';
import { PrismaService } from './prisma.service.js';

type Check = 'up' | 'down';

interface Health {
  status: 'ok' | 'error';
  checks: { database: Check; kubernetes: Check };
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cluster: Cluster,
  ) {}

  /**
   * The audit database and the Kubernetes API. The language model is not checked: it is an
   * external service with a usage limit, and when it fails each request is refused on its own.
   */
  @Public()
  @Get()
  @ApiOperation({ summary: 'Estado do serviço' })
  async check(): Promise<Health> {
    const [database, kubernetes] = await Promise.all([
      this.prisma.$queryRaw`SELECT 1`.then(
        () => 'up' as const,
        () => 'down' as const,
      ),
      this.cluster.ping().then((ok): Check => (ok ? 'up' : 'down')),
    ]);
    const ok = database === 'up' && kubernetes === 'up';
    const health: Health = { status: ok ? 'ok' : 'error', checks: { database, kubernetes } };
    if (!ok) throw new HttpException(health, HttpStatus.SERVICE_UNAVAILABLE);
    return health;
  }

  /** Liveness probe (Kubernetes): the process answers; dependencies are not checked. */
  @Public()
  @Get('live')
  @ApiExcludeEndpoint()
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Readiness probe (Kubernetes): the same checks as `/health`. */
  @Public()
  @Get('ready')
  @ApiExcludeEndpoint()
  ready(): Promise<Health> {
    return this.check();
  }
}
