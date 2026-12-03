import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';

import { AiRequestStatus, type AiRequest, PolicyDecision } from '../generated/prisma/client.js';

export const TEXT_MAX = 500;

export class SubmitRequestDto {
  @ApiProperty({
    example: 'Escala o occurrence-service para 4 réplicas',
    minLength: 3,
    maxLength: TEXT_MAX,
  })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Escreva o pedido em texto.' })
  @Length(3, TEXT_MAX, { message: `O pedido tem de ter entre 3 e ${TEXT_MAX} caracteres.` })
  text: string;
}

export class AiRequestDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'admin@sinaliza.pt' })
  userEmail: string;

  @ApiProperty({ example: 'Escala o occurrence-service para 4 réplicas' })
  text: string;

  @ApiProperty({ enum: AiRequestStatus, enumName: 'AiRequestStatus' })
  status: AiRequestStatus;

  @ApiProperty({
    description: 'Resposta em linguagem natural: resultado, plano ou motivo da recusa (RF06).',
    example:
      'O occurrence-service tem autoscaling: o mínimo do HPA passa a 4 réplicas e o máximo a 4. Confirme para aplicar (o plano é válido durante 10 minutos).',
  })
  reply: string;

  @ApiPropertyOptional({
    description: 'Intenção devolvida pelo modelo, depois de validada contra o esquema.',
    type: 'object',
    additionalProperties: true,
    example: { action: 'scale', target: 'occurrence-service', replicas: 4 },
  })
  intent?: unknown;

  @ApiPropertyOptional({ enum: PolicyDecision, enumName: 'PolicyDecision' })
  decision?: PolicyDecision;

  @ApiPropertyOptional({
    description: 'Regra das políticas que recusou o pedido.',
    example: 'Réplicas',
  })
  rule?: string;

  @ApiPropertyOptional({
    description:
      'Plano testado em dry-run: resumo, alterações (antes/depois), avisos e as operações enviadas à API do Kubernetes (RF05).',
    type: 'object',
    additionalProperties: true,
  })
  plan?: unknown;

  @ApiPropertyOptional({ description: 'Erro do modelo ou do Kubernetes, quando falhou.' })
  error?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'Até quando o plano pode ser confirmado.',
  })
  expiresAt?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  finishedAt?: string;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;
}

export class AiRequestPageDto {
  @ApiProperty({ type: [AiRequestDto] })
  items: AiRequestDto[];

  @ApiProperty({ example: 1 })
  page: number;

  @ApiProperty({ example: 20 })
  pageSize: number;

  @ApiProperty({ example: 1 })
  total: number;
}

export function toAiRequestDto(r: AiRequest): AiRequestDto {
  return {
    id: r.id,
    userEmail: r.userEmail,
    text: r.text,
    status: r.status,
    reply: r.reply,
    ...(r.intent === null ? {} : { intent: r.intent }),
    ...(r.decision === null ? {} : { decision: r.decision }),
    ...(r.rule === null ? {} : { rule: r.rule }),
    ...(r.plan === null ? {} : { plan: r.plan }),
    ...(r.error === null ? {} : { error: r.error }),
    ...(r.expiresAt === null ? {} : { expiresAt: r.expiresAt.toISOString() }),
    ...(r.finishedAt === null ? {} : { finishedAt: r.finishedAt.toISOString() }),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}
