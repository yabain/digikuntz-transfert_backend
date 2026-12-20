import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBody,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import {
  EasyTransactPayinService,
  EasyTransactWebhookResult,
} from './easy-transact-payin.service';

type RawBodyRequest = Request & { rawBody?: Buffer };

/**
 * Endpoint public des webhooks EasyTransact.
 *
 * La route est volontairement sans garde d'authentification : la sécurité
 * repose sur la signature HMAC `X-Signature` (ou `X-Facilitator-Signature`)
 * calculée sur le corps brut + `X-Timestamp`, vérifiée AVANT toute écriture.
 */
@ApiTags('easy-transact')
@Controller('easy-transact')
export class EasyTransactWebhookController {
  private readonly logger = new Logger(EasyTransactWebhookController.name);

  constructor(
    private readonly easyTransactPayinService: EasyTransactPayinService,
  ) {}

  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @ApiOperation({ summary: 'EasyTransact webhook endpoint' })
  @ApiBody({
    description: 'Webhook payload from EasyTransact.',
    schema: { type: 'object', additionalProperties: true },
  })
  @ApiResponse({ status: 200, description: 'Webhook received and processed.' })
  @ApiResponse({ status: 401, description: 'Invalid webhook signature.' })
  async handleWebhook(
    @Req() req: RawBodyRequest,
    @Body() body: any,
  ): Promise<EasyTransactWebhookResult> {
    const rawBody = Buffer.isBuffer(req.rawBody)
      ? req.rawBody.toString('utf8')
      : '';
    const signature =
      this.firstHeader(req.headers['x-signature']) ||
      this.firstHeader(req.headers['x-facilitator-signature']);
    const timestamp = this.firstHeader(req.headers['x-timestamp']);

    if (!rawBody) {
      this.logger.warn('EasyTransact webhook received without raw body');
    }

    return this.easyTransactPayinService.handleWebhook({
      rawBody,
      timestamp,
      signature,
      payload: body,
    });
  }

  private firstHeader(value: string | string[] | undefined): string | undefined {
    if (Array.isArray(value)) {
      return typeof value[0] === 'string' ? value[0] : undefined;
    }
    return typeof value === 'string' ? value : undefined;
  }
}
