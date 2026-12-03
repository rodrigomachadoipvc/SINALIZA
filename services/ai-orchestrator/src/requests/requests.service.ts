import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import {
  type AuthUser,
  conflict,
  forbidden,
  LocalizedHttpException,
  notFound,
  type PaginationQueryDto,
  skipTake,
} from '@sinaliza/service-kit';

import { Cluster, ClusterError, type NamespaceState } from '../cluster/cluster.js';
import { ORCHESTRATOR_CONFIG, type OrchestratorConfig } from '../config.js';
import {
  type AiRequest,
  AiRequestStatus,
  PolicyDecision,
  type Prisma,
} from '../generated/prisma/client.js';
import { type Intent, isChange } from '../intent/intent.schema.js';
import { InterpreterService } from '../intent/interpreter.service.js';
import { buildPlan, type Plan } from '../plan/planner.js';
import { evaluate } from '../policy/guardrails.js';
import { PrismaService } from '../prisma.service.js';
import { answer } from './answers.js';

const NOT_PENDING = 'Este pedido já não está à espera de confirmação.';

export const Replies = {
  UNAVAILABLE:
    'O modelo de linguagem não está disponível de momento. O pedido foi recusado e nada foi alterado. Tente novamente daqui a pouco.',
  RATE_LIMITED:
    'O limite de utilização do modelo de linguagem foi atingido. O pedido foi recusado e nada foi alterado. Tente novamente mais tarde.',
  CLUSTER_DOWN:
    'Não foi possível ler o estado do cluster. O pedido foi recusado e nada foi alterado.',
  INVALID:
    'Não consegui interpretar o pedido. Reformule-o, indicando o serviço e o valor pretendidos (por exemplo: «Escala o occurrence-service para 3 réplicas»).',
  CANCELLED: 'Pedido cancelado. Nada foi alterado.',
} as const;

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

/**
 * The request flow of spec 6.1: interpret, validate, check the guardrails, plan with a dry-run,
 * wait for the confirmation and apply. Every step is written to the audit table (RF08).
 */
@Injectable()
export class RequestsService {
  private readonly logger = new Logger(RequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cluster: Cluster,
    private readonly interpreter: InterpreterService,
    @Inject(ORCHESTRATOR_CONFIG) private readonly config: OrchestratorConfig,
  ) {}

  private record(
    user: AuthUser,
    text: string,
    data: Omit<Prisma.AiRequestCreateInput, 'userId' | 'userEmail' | 'text'>,
  ): Promise<AiRequest> {
    return this.prisma.aiRequest.create({
      data: { userId: user.id, userEmail: user.email, text, ...data },
    });
  }

  /** Records the refusal and answers 503: without the model or the cluster nothing is applied. */
  private async refuseUnavailable(
    user: AuthUser,
    text: string,
    reply: string,
    error: string,
  ): Promise<never> {
    const saved = await this.record(user, text, {
      status: AiRequestStatus.FALHADO,
      reply,
      error,
      finishedAt: new Date(),
    });
    throw new LocalizedHttpException(HttpStatus.SERVICE_UNAVAILABLE, reply, {
      requestId: saved.id,
    });
  }

  async submit(user: AuthUser, text: string): Promise<AiRequest> {
    let state: NamespaceState;
    try {
      state = await this.cluster.snapshot();
    } catch (error) {
      return this.refuseUnavailable(user, text, Replies.CLUSTER_DOWN, (error as Error).message);
    }

    const interpretation = await this.interpreter.interpret(text, state);
    if (interpretation.kind === 'unavailable') {
      const reply = interpretation.rateLimited ? Replies.RATE_LIMITED : Replies.UNAVAILABLE;
      return this.refuseUnavailable(user, text, reply, 'language model unavailable');
    }
    if (interpretation.kind === 'invalid') {
      return this.record(user, text, {
        status: AiRequestStatus.A_CLARIFICAR,
        reply: Replies.INVALID,
        finishedAt: new Date(),
      });
    }
    return this.handle(user, text, interpretation.intent, state);
  }

  private async handle(
    user: AuthUser,
    text: string,
    intent: Intent,
    state: NamespaceState,
  ): Promise<AiRequest> {
    if (intent.action === 'clarify') {
      return this.record(user, text, {
        status: AiRequestStatus.A_CLARIFICAR,
        intent: json(intent),
        reply: intent.question,
        finishedAt: new Date(),
      });
    }
    if (intent.action === 'query') {
      return this.record(user, text, {
        status: AiRequestStatus.RESPONDIDO,
        intent: json(intent),
        reply: answer(intent, state),
        finishedAt: new Date(),
      });
    }

    const verdict = evaluate(intent, state, this.config.policy);
    if (!verdict.allowed || !isChange(intent)) {
      const rule = verdict.allowed ? 'Operações proibidas' : verdict.rule;
      const reason = verdict.allowed ? '' : verdict.reason;
      return this.record(user, text, {
        status: AiRequestStatus.RECUSADO,
        intent: json(intent),
        decision: PolicyDecision.RECUSADO,
        rule,
        reply: `Pedido recusado pela regra «${rule}». ${reason}`.trim(),
        finishedAt: new Date(),
      });
    }

    const plan = buildPlan(intent, state);
    try {
      for (const operation of plan.operations) await this.cluster.execute(operation, true);
    } catch (error) {
      const message = error instanceof ClusterError ? error.message : String(error);
      return this.record(user, text, {
        status: AiRequestStatus.FALHADO,
        intent: json(intent),
        decision: PolicyDecision.PERMITIDO,
        plan: json(plan),
        reply: `O Kubernetes recusou o plano no teste (dry-run): ${message}. Nada foi alterado.`,
        error: message,
        finishedAt: new Date(),
      });
    }

    const ttl = this.config.planTtlMinutes;
    return this.record(user, text, {
      status: AiRequestStatus.A_AGUARDAR_CONFIRMACAO,
      intent: json(intent),
      decision: PolicyDecision.PERMITIDO,
      plan: json(plan),
      reply: `${plan.summary} O plano passou o teste no servidor (dry-run). Confirme para aplicar (válido durante ${ttl} minutos).`,
      expiresAt: new Date(Date.now() + ttl * 60_000),
    });
  }

  private async pending(user: AuthUser, id: string): Promise<AiRequest> {
    const request = await this.get(id);
    if (request.userId !== user.id) {
      throw forbidden('Só o administrador que fez o pedido o pode confirmar ou cancelar.');
    }
    if (request.status !== AiRequestStatus.A_AGUARDAR_CONFIRMACAO) throw conflict(NOT_PENDING);
    if (request.expiresAt && request.expiresAt.getTime() < Date.now()) {
      await this.prisma.aiRequest.updateMany({
        where: { id, status: AiRequestStatus.A_AGUARDAR_CONFIRMACAO },
        data: { status: AiRequestStatus.EXPIRADO, finishedAt: new Date() },
      });
      throw conflict('O plano expirou sem ser confirmado. Faça o pedido novamente.');
    }
    return request;
  }

  /** Applies exactly the operations the administrator saw (RF04, RF05). */
  async confirm(user: AuthUser, id: string): Promise<AiRequest> {
    const request = await this.pending(user, id);
    // Only one confirmation wins, even with several replicas or a double click.
    const claimed = await this.prisma.aiRequest.updateMany({
      where: { id, status: AiRequestStatus.A_AGUARDAR_CONFIRMACAO },
      data: { status: AiRequestStatus.A_APLICAR },
    });
    if (claimed.count === 0) throw conflict(NOT_PENDING);

    const plan = request.plan as unknown as Plan;
    let applied = 0;
    try {
      for (const operation of plan.operations) {
        await this.cluster.execute(operation, false);
        applied += 1;
      }
    } catch (error) {
      const message = error instanceof ClusterError ? error.message : String(error);
      this.logger.error(`request ${id}: apply failed after ${applied} operations: ${message}`);
      return this.prisma.aiRequest.update({
        where: { id },
        data: {
          status: AiRequestStatus.FALHADO,
          error: message,
          reply:
            applied === 0
              ? `A alteração falhou: ${message}. Nada foi alterado.`
              : `A alteração falhou a meio (${applied} de ${plan.operations.length} operações aplicadas): ${message}.`,
          finishedAt: new Date(),
        },
      });
    }
    return this.prisma.aiRequest.update({
      where: { id },
      data: {
        status: AiRequestStatus.APLICADO,
        reply: `Feito. ${plan.summary}`,
        finishedAt: new Date(),
      },
    });
  }

  async cancel(user: AuthUser, id: string): Promise<AiRequest> {
    await this.pending(user, id);
    const cancelled = await this.prisma.aiRequest.updateMany({
      where: { id, status: AiRequestStatus.A_AGUARDAR_CONFIRMACAO },
      data: { status: AiRequestStatus.CANCELADO, reply: Replies.CANCELLED, finishedAt: new Date() },
    });
    if (cancelled.count === 0) throw conflict(NOT_PENDING);
    return this.get(id);
  }

  async get(id: string): Promise<AiRequest> {
    const request = await this.prisma.aiRequest.findUnique({ where: { id } });
    if (!request) throw notFound('O pedido não existe.');
    return request;
  }

  async list(query: PaginationQueryDto): Promise<{ items: AiRequest[]; total: number }> {
    const [items, total] = await this.prisma.$transaction([
      this.prisma.aiRequest.findMany({ orderBy: { createdAt: 'desc' }, ...skipTake(query) }),
      this.prisma.aiRequest.count(),
    ]);
    return { items, total };
  }
}
