import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type mongoose from 'mongoose';
import { Gateway } from 'src/gateway/gateway.schema';
import { CryptService } from 'src/dev/crypt.service';
import { PayinService } from 'src/payin/payin.service';
import { PayinProvider, PayinStatus } from 'src/payin/payin.schema';
import { TransactionService } from 'src/transaction/transaction.service';
import { TStatus } from 'src/transaction/transaction.schema';
import { FlutterwaveService } from 'src/flutterwave/flutterwave.service';
import {
  EasyTransactLocalStatus,
  EasyTransactService,
  mapEasyTransactStatusToLocal,
} from './easy-transact.service';

export interface EasyTransactGatewayResolution {
  gateway: any;
  credentials: Record<string, any>;
}

export interface EasyTransactWebhookInput {
  rawBody: string;
  timestamp?: string;
  signature?: string;
  payload: any;
}

export interface EasyTransactWebhookResult {
  status: 'ok';
  ignored?: string;
  payin?: any;
}

/**
 * Orchestration du cycle de vie des payins EasyTransact.
 *
 * Centralise la réconciliation (statut distant → payin/transaction locaux) et
 * la réception des webhooks signés. Fourni par `FlutterwaveModule` (accès à
 * `FlutterwaveService`, `TransactionService`, `PayinService` et au modèle
 * `Gateway`), il est consommé par :
 *  - le cron de réconciliation (`PayinCron`),
 *  - le polling rapide du module DEV (`DevService`),
 *  - le contrôleur webhook (`EasyTransactWebhookController`).
 *
 * Garanties :
 *  - idempotence : `markPendingPayinTerminal` ne transitionne que depuis
 *    `pending`, les transitions déjà terminales sont ignorées ;
 *  - crédit idempotent : `processSuccessfulPayin` est rappelé sans risque et
 *    répare un crédit manqué en cas de rejeu webhook ;
 *  - aucune écriture avant vérification de signature pour un webhook.
 */
@Injectable()
export class EasyTransactPayinService {
  private readonly logger = new Logger(EasyTransactPayinService.name);

  constructor(
    private readonly easyTransactService: EasyTransactService,
    private readonly payinService: PayinService,
    private readonly transactionService: TransactionService,
    private readonly flutterwaveService: FlutterwaveService,
    private readonly cryptService: CryptService,
    @InjectModel(Gateway.name)
    private readonly gatewayModel: mongoose.Model<Gateway>,
  ) {}

  /**
   * Charge une passerelle EasyTransact (par id si fourni, sinon active pour la
   * devise), déchiffre ses credentials et les injecte dans le client HTTP.
   * Lève une erreur explicite si aucune passerelle n'est exploitable.
   */
  async loadGateway(
    currency: string,
    gatewayId?: string,
  ): Promise<EasyTransactGatewayResolution> {
    const normalizedCurrency = String(currency || '')
      .trim()
      .toUpperCase();
    let gateway: any = null;

    if (gatewayId && /^[a-f0-9]{24}$/i.test(gatewayId)) {
      gateway = await this.gatewayModel.findById(gatewayId).exec();
      if (gateway && gateway.type !== 'easy_transact') {
        gateway = null;
      }
    }
    if (!gateway) {
      const filter: Record<string, any> = {
        type: 'easy_transact',
        isActive: true,
      };
      if (normalizedCurrency) filter.currency = normalizedCurrency;
      gateway = await this.gatewayModel.findOne(filter).exec();
    }
    if (!gateway) {
      throw new NotFoundException(
        `No active easy_transact gateway found for ${normalizedCurrency || 'unknown currency'}`,
      );
    }

    let credentials: Record<string, any> = {};
    try {
      const decrypted = this.cryptService.decryptWithPassphrase(
        gateway.credentials,
      );
      const parsed = JSON.parse(decrypted);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        credentials = parsed;
      }
    } catch {
      credentials = {};
    }

    this.easyTransactService.setCredentials(credentials);
    return { gateway, credentials };
  }

  /**
   * Réconcilie un payin EasyTransact pending via l'API de statut.
   *
   * @param {string} txRef - Référence locale du payin (`vendor_reference` EasyTransact).
   * @param {number} closeMinutes - Délai au-delà duquel un payin encore pending
   *   est clôturé en `cancelled`.
   * @returns {Promise<EasyTransactLocalStatus>} - Statut local résultant.
   */
  async reconcilePayin(
    txRef: string,
    closeMinutes = 30,
  ): Promise<EasyTransactLocalStatus> {
    const payin: any = await this.payinService.getPayinByTxRef(txRef);
    if (!payin) {
      throw new NotFoundException(`Payin ${txRef} not found`);
    }
    if (payin.status === PayinStatus.SUCCESSFUL) return 'successful';
    if (payin.status === PayinStatus.FAILED) return 'failed';
    if (payin.status === PayinStatus.CANCELLED) return 'cancelled';
    if (payin.status !== PayinStatus.PENDING) return 'pending';

    await this.loadGateway(
      String(payin.currency || ''),
      String(payin.meta?.gatewayId || ''),
    );
    if (!this.easyTransactService.isConfigured()) {
      throw new HttpException(
        {
          message:
            'EasyTransact gateway is not configured (missing EASY_TRANSACT_API_KEY)',
          code: 'EASY_TRANSACT_NOT_CONFIGURED',
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const vendorReference = String(payin.meta?.vendorReference || payin.txRef);
    const remote = await this.easyTransactService.getTransactionStatus(
      vendorReference,
    );
    const mapped = mapEasyTransactStatusToLocal(remote.status);

    if (mapped === 'successful') {
      await this.finalizeSuccess(payin, remote.data);
      return 'successful';
    }
    if (mapped === 'failed') {
      await this.finalizeFailure(
        payin,
        PayinStatus.FAILED,
        TStatus.PAYINERROR,
        remote.data,
        {
          source: 'easy_transact',
          message: 'EasyTransact payment failed',
          upstreamStatus: remote.status,
        },
      );
      return 'failed';
    }
    if (mapped === 'cancelled') {
      await this.finalizeFailure(
        payin,
        PayinStatus.CANCELLED,
        TStatus.PAYINCLOSED,
        remote.data,
      );
      return 'cancelled';
    }

    // Toujours pending après le délai de clôture : on libère la transaction et
    // le payin sans crédit (aucune confirmation de débit).
    if (this.payinService.hasExpiredInMinutes(payin.createdAt, closeMinutes)) {
      await this.finalizeFailure(
        payin,
        PayinStatus.CANCELLED,
        TStatus.PAYINCLOSED,
        remote.data,
        {
          source: 'easy_transact',
          message: `EasyTransact payment expired after ${closeMinutes} minutes`,
          upstreamStatus: remote.status,
        },
      );
      return 'cancelled';
    }

    return 'pending';
  }

  /**
   * Traite une livraison webhook EasyTransact.
   *
   * Ordre imposé : localiser le payin → charger les credentials de SA
   * passerelle → vérifier la signature HMAC sur le corps brut → seulement
   * alors modifier l'état. Une signature invalide ne touche jamais la base.
   */
  async handleWebhook(
    input: EasyTransactWebhookInput,
  ): Promise<EasyTransactWebhookResult> {
    const payload =
      input.payload && typeof input.payload === 'object' ? input.payload : {};
    const vendorReference =
      typeof payload.vendor_reference === 'string'
        ? payload.vendor_reference.trim()
        : '';
    const rawStatus =
      typeof payload.status === 'string' ? payload.status.trim() : '';

    if (!vendorReference || !rawStatus) {
      return { status: 'ok', ignored: 'missing_fields' };
    }

    const payin: any = await this.payinService.getPayinByTxRef(vendorReference);
    if (!payin || payin.provider !== PayinProvider.EASY_TRANSACT) {
      return { status: 'ok', ignored: 'payin_not_found' };
    }

    if (!input.rawBody) {
      throw new UnauthorizedException('Missing raw request body');
    }

    await this.loadGateway(
      String(payin.currency || ''),
      String(payin.meta?.gatewayId || ''),
    );
    if (!this.easyTransactService.hasWebhookSecret()) {
      throw new ServiceUnavailableException(
        'EasyTransact webhook verification is not configured',
      );
    }
    const valid = this.easyTransactService.verifyWebhookSignature(
      input.rawBody,
      input.timestamp,
      input.signature,
    );
    if (!valid) {
      this.logger.warn(
        `Rejected EasyTransact webhook for ${vendorReference}: invalid signature`,
      );
      throw new UnauthorizedException('Invalid EasyTransact webhook signature');
    }

    const mapped = mapEasyTransactStatusToLocal(rawStatus);
    if (mapped === 'pending') {
      return { status: 'ok', ignored: `status:${rawStatus}` };
    }

    if (mapped === 'successful') {
      if (
        payin.status === PayinStatus.FAILED ||
        payin.status === PayinStatus.CANCELLED
      ) {
        this.logger.warn(
          `EasyTransact webhook SUCCESS for already ${payin.status} payin ${vendorReference} ignored`,
        );
        return { status: 'ok', ignored: `already_${payin.status}` };
      }
      if (payin.status === PayinStatus.SUCCESSFUL) {
        // Rejeu / réparation : le crédit est idempotent.
        await this.creditTransaction(payin.transactionId);
        return { status: 'ok', payin };
      }

      const updated = await this.payinService.markPendingPayinTerminal(
        payin.txRef,
        PayinStatus.SUCCESSFUL,
        { raw: payload },
      );
      if (updated) {
        await this.creditTransaction(payin.transactionId);
        return { status: 'ok', payin: updated };
      }

      // Course avec une autre voie (polling, cron) : on relit l'état final et on
      // crédite seulement s'il est bien passé `successful`.
      const latest: any = await this.payinService.getPayinByTxRef(payin.txRef);
      if (latest?.status === PayinStatus.SUCCESSFUL) {
        await this.creditTransaction(latest.transactionId);
      }
      return { status: 'ok', payin: latest ?? payin };
    }

    const normalizedStatus = rawStatus.toUpperCase();

    // REVERSED / REFUNDED après un succès : sort du périmètre de l'encaissement
    // direct (reprise comptable manuelle). On acquitte pour éviter les rejeux.
    if (
      (normalizedStatus === 'REVERSED' || normalizedStatus === 'REFUNDED') &&
      payin.status === PayinStatus.SUCCESSFUL
    ) {
      this.logger.warn(
        `EasyTransact ${normalizedStatus} for already successful payin ${vendorReference}: manual reconciliation required`,
      );
      return {
        status: 'ok',
        ignored: `post_success_${normalizedStatus.toLowerCase()}`,
      };
    }

    if (mapped === 'failed') {
      const reason =
        typeof payload.failure_reason === 'string' && payload.failure_reason
          ? payload.failure_reason
          : 'EasyTransact payment failed';
      await this.finalizeFailure(
        payin,
        PayinStatus.FAILED,
        TStatus.PAYINERROR,
        payload,
        {
          source: 'easy_transact',
          message: reason,
          upstreamStatus: rawStatus,
        },
      );
      return { status: 'ok', payin };
    }

    await this.finalizeFailure(
      payin,
      PayinStatus.CANCELLED,
      TStatus.PAYINCLOSED,
      payload,
      {
        source: 'easy_transact',
        message: `EasyTransact payment ${normalizedStatus || rawStatus}`,
        upstreamStatus: rawStatus,
      },
    );
    return { status: 'ok', payin };
  }

  private async finalizeSuccess(payin: any, raw: unknown): Promise<void> {
    const updated = await this.payinService.markPendingPayinTerminal(
      payin.txRef,
      PayinStatus.SUCCESSFUL,
      { raw },
    );
    if (updated) {
      await this.creditTransaction(payin.transactionId);
    }
  }

  private async finalizeFailure(
    payin: any,
    status: PayinStatus,
    txStatus: TStatus,
    raw: unknown,
    error?: Record<string, unknown>,
  ): Promise<void> {
    const updated = await this.payinService.markPendingPayinTerminal(
      payin.txRef,
      status,
      {
        raw,
        ...(error ? { error } : {}),
      },
    );
    if (!updated) return;

    const transactionId = String(payin.transactionId || '');
    if (!transactionId) return;
    try {
      await this.transactionService.updateTransactionStatus(
        transactionId,
        txStatus,
        raw,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Could not close transaction ${transactionId} after EasyTransact ${status}: ${
          err instanceof Error ? err.message : 'unknown error'
        }`,
      );
    }
  }

  /**
   * Crédite la transaction après un payin `successful`. `processSuccessfulPayin`
   * est idempotent (claim atomique + clé de mouvement de solde unique) : un
   * rejeu ou deux voies concurrentes ne peuvent pas créditer deux fois.
   */
  private async creditTransaction(transactionId: unknown): Promise<void> {
    const id = String(transactionId || '');
    if (!id) {
      this.logger.warn('EasyTransact successful payin has no transactionId');
      return;
    }
    try {
      const transaction = await this.transactionService.findById(id);
      if (!transaction) {
        this.logger.warn(
          `EasyTransact successful payin references missing transaction ${id}`,
        );
        return;
      }
      await this.flutterwaveService.processSuccessfulPayin(transaction, id);
    } catch (err: unknown) {
      this.logger.error(
        `Could not credit transaction ${id} for EasyTransact payin: ${
          err instanceof Error ? err.message : 'unknown error'
        }`,
      );
    }
  }
}
