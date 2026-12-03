import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  type AuthUser,
  CurrentUser,
  notFound,
  paginate,
  PaginationQueryDto,
  Roles,
} from '@sinaliza/service-kit';
import { type Paginated, UserRole } from '@sinaliza/shared';

import {
  AiRequestDto,
  AiRequestPageDto,
  SubmitRequestDto,
  toAiRequestDto,
} from './requests.dto.js';
import { RequestsService } from './requests.service.js';

const requestIdPipe = new ParseUUIDPipe({
  exceptionFactory: () => notFound('O pedido não existe.'),
});

/** Natural-language operation of the cluster, for administrators only (RF09). */
@ApiTags('ai')
@ApiBearerAuth()
@Roles(UserRole.ADMIN)
@Controller('ai/requests')
export class RequestsController {
  constructor(private readonly requests: RequestsService) {}

  @Post()
  @ApiOperation({
    summary: 'Enviar um pedido em linguagem natural (ADMIN, RF01–RF03, RF07)',
    description:
      'Perguntas sobre o cluster são respondidas logo. Alterações passam pelas políticas e por um dry-run e ficam à espera de confirmação.',
  })
  @ApiResponse({ status: 201, type: AiRequestDto })
  @ApiResponse({
    status: 503,
    description: 'O modelo de linguagem ou o cluster não responderam; nada foi alterado.',
  })
  async submit(
    @CurrentUser() user: AuthUser,
    @Body() dto: SubmitRequestDto,
  ): Promise<AiRequestDto> {
    return toAiRequestDto(await this.requests.submit(user, dto.text));
  }

  @Get()
  @ApiOperation({
    summary: 'Auditoria: todos os pedidos, do mais recente para o mais antigo (RF08)',
  })
  @ApiResponse({ status: 200, type: AiRequestPageDto })
  async list(@Query() query: PaginationQueryDto): Promise<Paginated<AiRequestDto>> {
    const { items, total } = await this.requests.list(query);
    return paginate(items.map(toAiRequestDto), total, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Ver um pedido' })
  @ApiResponse({ status: 200, type: AiRequestDto })
  async get(@Param('id', requestIdPipe) id: string): Promise<AiRequestDto> {
    return toAiRequestDto(await this.requests.get(id));
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirmar e aplicar o plano no cluster (RF04, RF05)' })
  @ApiResponse({ status: 200, type: AiRequestDto })
  @ApiResponse({ status: 409, description: 'O pedido já não está à espera de confirmação.' })
  async confirm(
    @CurrentUser() user: AuthUser,
    @Param('id', requestIdPipe) id: string,
  ): Promise<AiRequestDto> {
    return toAiRequestDto(await this.requests.confirm(user, id));
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancelar um plano sem o aplicar' })
  @ApiResponse({ status: 200, type: AiRequestDto })
  @ApiResponse({ status: 409, description: 'O pedido já não está à espera de confirmação.' })
  async cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', requestIdPipe) id: string,
  ): Promise<AiRequestDto> {
    return toAiRequestDto(await this.requests.cancel(user, id));
  }
}
