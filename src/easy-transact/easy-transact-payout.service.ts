/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-return */
import {
  ConflictException,
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type mongoose from 'mongoose';
import { randomBytes } from 'crypto';
import { Gateway } from 'src/gateway/gateway.schema';
import { CryptService } from 'src/dev/crypt.service';
import {
  Payout,
  PayoutDocument,
  PayoutProvider,
  PayoutStatus,
} from 'src/payout/payout.schema';
import { TransactionService } from 'src/transaction/transaction.service';
import { TStatus } from 'src/transaction/transaction.schema';
import { OperationNotificationService } from 'src/notification/operation-notification.service';
import {
  EasyTransactInitiatePayload,
  EasyTransactLocalStatus,
  EasyTransactService,
  mapEasyTransactStatusToLocal,
  normalizeEasyTransactMsisdn,
} from './easy-transact.service';
import { loadEasyTransactGateway } from './easy-transact-gateway.util';
import type {
  EasyTransactWebhookInput,
  EasyTransactWebhookResult,
} from './easy-transact-payin.service';

const DIAL_TO_ISO2: Record<string, string> = {
  '237': 'CM',
  '221': 'SN',
  '241': 'GA',
  '235': 'TD',
  '242': 'CG',
  '236': 'CF',
  '240': 'GQ',
  '225': 'CI',
  '226': 'BF',
  '223': 'ML',
  '233': 'GH',
  '234': 'NG',
  '256': 'UG',
  '250': 'RW',
  '254': 'KE',
};

const ISO3_TO_ISO2: Record<string, string> = {
  CMR: 'CM',
  SEN: 'SN',
  GAB: 'GA',
  TCD: 'TD',
  COG: 'CG',
  CAF: 'CF',
  GNQ: 'GQ',
  CIV: 'CI',
  BFA: 'BF',
  MLI: 'ML',
  GHA: 'GH',
  NGA: 'NG',
  UGA: 'UG',
  RWA: 'RW',
  KEN: 'KE',
};

const CURRENCY_TO_COUNTRY: Record<string, string> = {
  XAF: 'CM',
  NGN: 'NG',
  KES: 'KE',
  GHS: 'GH',
  RWF: 'RW',
  UGX: 'UG',
  XOF: 'SN',
};

/**
 * Orchestration des payouts EasyTransact (`CASH_OUT`).
 *
 * Contrairement aux payins, un payout ne crée pas de document `Payin` : il
 * s'appuie sur le `Payout` local et sur la transaction sortante déjà débitée
 * (`withdrawal`, `transfer`, `systemWithdrawal`, `apiCall`).
 *
 * Garanties financières :
 *  - la transaction est claim atomiquement (`PAYINSUCCESS` → `PAYOUTPENDING`)
 *    avant tout appel partenaire ;
 *  - le `Payout` est créé AVANT l'appel d'initiation : si le résultat est
 *    ambigu (timeout/5xx), il reste `PROCESSING` et le cron de statut le
 *    réconcilie au lieu de rembourser à tort ;
 *  - un refus explicite pré-charge (4xx) ou une erreur d'authentification
 *    clôture la transaction en `PAYOUTERROR` (remboursement) sans laisser de
 *    payout pendant ;
 *  - les transitions terminales sont idempotentes et ne peuvent pas écraser un
 *    payout déjà `SUCCESSFUL` ou `FAILED`.
 */
@Injectable()
export class EasyTransactPayoutService {
  private readonly logger = new Logger(EasyTransactPayoutService.name);

  constructor(
    private readonly easyTransactService: EasyTransactService,
    @Inject(forwardRef(() => TransactionService))
    private readonly transactionService: TransactionService,
    private readonly operationNotificationService: OperationNotificationService,
    private readonly cryptService: CryptService,
    @InjectModel(Gateway.name)
    private readonly gatewayModel: mongoose.Model<Gateway>,
    @InjectModel(Payout.name)
    private readonly payoutModel: mongoose.Model<PayoutDocument>,
  ) {}

  async initiatePayout(
    transactionId: string,
    userId: any,
    retrying = false,
    gatewayId?: string,
  ): Promise<any> {
    if (retrying) {
      const current = await this.transactionService.findById(transactionId);
      if (current?.isApiPayout === true) {
        throw new ConflictException(
          'Retry not allowed for API payouts. Create a new payout request from the API instead.',
        );
      }
    }

    const transaction =
      await this.transactionService.claimTransactionForPayout(transactionId);
    if (!transaction) {
      const current = await this.transactionService.findById(transactionId);
      if (!current) {
        throw new NotFoundException('Transaction not found');
      }
      throw new ConflictException(
        'Payout already initiated or transaction not eligible for payout',
      );
    }

    const reference = this.generateReference();
    const previousTxRef = transaction.txRef || reference;
    const currency = this.resolveCurrency(transaction);
    let localPayout: any = null;
    let payload: EasyTransactInitiatePayload;

    try {
      const amount = this.resolvePayoutAmount(transaction);
      const countryCode = this.resolveCountryCode(transaction, currency);
      const rawNumber = String(
        transaction.bankAccountNumber ||
          transaction.receiverMobileAccountNumber ||
          transaction.receiverContact ||
          '',
      ).trim();
      const beneficiary = normalizeEasyTransactMsisdn(rawNumber, countryCode);
      if (!beneficiary) {
        throw new HttpException(
          {
            message:
              'EasyTransact payout requires a valid beneficiary mobile number',
            code: 'EASY_TRANSACT_INVALID_BENEFICIARY',
          },
          HttpStatus.BAD_REQUEST,
        );
      }

      const payoutType = this.resolvePayoutType(transaction);
      if (payoutType === 'bank') {
        throw new HttpException(
          {
            message:
              'EasyTransact payout only supports mobile money beneficiaries',
            code: 'EASY_TRANSACT_BANK_PAYOUT_UNSUPPORTED',
          },
          HttpStatus.BAD_REQUEST,
        );
      }

      const gatewayResolution = await loadEasyTransactGateway({
        gatewayModel: this.gatewayModel,
        cryptService: this.cryptService,
        easyTransactService: this.easyTransactService,
        currency,
        gatewayId,
      });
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

      localPayout = await this.createPayoutRecord({
        reference,
        txRef: previousTxRef,
        transactionId: transaction._id,
        userId,
        type: payoutType,
        amount,
        sourceCurrency: currency,
        destinationCurrency: currency,
        accountBankCode:
          transaction.bankCode || transaction.paymentMethod || undefined,
        accountNumber: beneficiary,
        narration: this.toAlphanumeric(
          transaction.raisonForTransfer || 'Payout',
        ),
        gatewayId: String(gatewayResolution.gateway._id),
      });

      await this.transactionService.updateTransactionTxRef(
        transactionId,
        reference,
      );

      payload = {
        amount: String(amount),
        currency_code: currency,
        service_code: this.easyTransactService.getPayoutServiceCode(),
        country_code: countryCode,
        // Contrat partenaire : les deux numéros portent le bénéficiaire.
        sender_number: beneficiary,
        receiver_number: beneficiary,
        vendor_reference: reference,
      };
    } catch (error) {
      await this.failSetup(transactionId, localPayout, error);
      throw error;
    }

    let result: any;
    try {
      result = await this.easyTransactService.initiateTransaction(payload);
    } catch (error) {
      return this.handleInitiationError(
        transactionId,
        localPayout,
        error,
        transaction,
      );
    }

    return this.applyInitiationResult(transactionId, localPayout, result);
  }

  async verifyPayout(reference: string, updateOnPending = false): Promise<any> {
    const local: any = await this.payoutModel
      .findOne({ reference })
      .lean()
      .exec();
    if (!local) {
      throw new NotFoundException('Payout not found');
    }
    if (
      local.status === PayoutStatus.SUCCESSFUL ||
      local.status === PayoutStatus.FAILED
    ) {
      await this.reconcileTransactionWithTerminalPayout(local);
      return local;
    }

    await this.loadGatewayForPayout(local);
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

    const remote = await this.easyTransactService.getTransactionStatus(
      local.reference,
    );
    const mapped = mapEasyTransactStatusToLocal(remote.status);

    if (mapped === 'pending') {
      if (updateOnPending) {
        await this.updatePayoutRaw(local.reference, remote.raw);
        this.logger.debug(
          `EasyTransact payout ${local.reference} still pending upstream`,
        );
      }
      return { ...local, raw: remote.raw, upstreamStatus: remote.status };
    }

    const { payout } = await this.applyResolvedStatus(
      local,
      mapped,
      remote.raw,
      remote.status,
    );
    return payout;
  }

  /**
   * Traite un webhook EasyTransact pour un payout. Retourne `null` si la
   * référence n'appartient à aucun payout EasyTransact, afin que le service de
   * payin puisse conserver son comportement historique (`payin_not_found`).
   */
  async handleWebhook(
    input: EasyTransactWebhookInput,
  ): Promise<EasyTransactWebhookResult | null> {
    const payload =
      input.payload && typeof input.payload === 'object' ? input.payload : {};
    const vendorReference =
      typeof payload.vendor_reference === 'string'
        ? payload.vendor_reference.trim()
        : '';
    const rawStatus =
      typeof payload.status === 'string' ? payload.status.trim() : '';

    if (!vendorReference || !rawStatus) return null;

    const local: any = await this.payoutModel
      .findOne({
        reference: vendorReference,
        provider: PayoutProvider.EASY_TRANSACT,
      })
      .lean()
      .exec();
    if (!local) return null;

    if (!input.rawBody) {
      throw new UnauthorizedException('Missing raw request body');
    }

    await this.loadGatewayForPayout(local);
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
        `Rejected EasyTransact payout webhook for ${vendorReference}: invalid signature`,
      );
      throw new UnauthorizedException('Invalid EasyTransact webhook signature');
    }

    const mapped = mapEasyTransactStatusToLocal(rawStatus);
    if (mapped === 'pending') {
      return { status: 'ok', ignored: `status:${rawStatus}` };
    }

    const { payout, ignored } = await this.applyResolvedStatus(
      local,
      mapped,
      payload,
      rawStatus,
    );
    if (ignored) return { status: 'ok', ignored, payout };
    return { status: 'ok', payout };
  }

  private async applyInitiationResult(
    transactionId: string,
    localPayout: any,
    result: any,
  ): Promise<any> {
    const mapped = mapEasyTransactStatusToLocal(result?.status);

    if (mapped === 'successful') {
      const transaction = await this.transactionService.updateTransactionStatus(
        transactionId,
        TStatus.PAYOUTSUCCESS,
        result.raw,
      );
      if (transaction?.status === TStatus.PAYOUTSUCCESS) {
        this.notifySuccess(transaction);
      }
      await this.transitionPayout(
        localPayout.reference,
        PayoutStatus.SUCCESSFUL,
        result.raw,
      );
      return transaction;
    }

    if (mapped === 'failed' || mapped === 'cancelled') {
      const transaction = await this.transactionService.updateTransactionStatus(
        transactionId,
        TStatus.PAYOUTERROR,
        result.raw,
      );
      if (transaction?.status === TStatus.PAYOUTERROR) {
        void this.operationNotificationService
          .notifyAdminPayoutFailed(transaction)
          .catch(() => undefined);
      }
      await this.transitionPayout(
        localPayout.reference,
        PayoutStatus.FAILED,
        result.raw,
      );
      return transaction;
    }

    const transaction = await this.transactionService.updateTransactionStatus(
      transactionId,
      TStatus.PAYOUTPENDING,
      result.raw,
    );
    await this.updatePayoutRaw(localPayout.reference, result.raw);
    return transaction;
  }

  private async handleInitiationError(
    transactionId: string,
    localPayout: any,
    error: any,
    claimedTransaction: any,
  ): Promise<any> {
    const details = this.getErrorPayload(error);

    if (this.isAmbiguousError(details)) {
      this.logger.warn(
        `EasyTransact payout ${localPayout?.reference} outcome unknown; keeping payout pending for reconciliation`,
      );
      await this.updatePayoutRaw(localPayout.reference, details);
      const transaction = await this.transactionService
        .updateTransactionStatus(transactionId, TStatus.PAYOUTPENDING, details)
        .catch(() => claimedTransaction);
      return transaction;
    }

    await this.markPayoutFailed(transactionId, localPayout, details);
    throw error;
  }

  private async failSetup(
    transactionId: string,
    localPayout: any,
    error: any,
  ): Promise<void> {
    const details = this.getErrorPayload(error);
    await this.markPayoutFailed(transactionId, localPayout, details);
  }

  private async markPayoutFailed(
    transactionId: string,
    localPayout: any,
    details: any,
  ): Promise<void> {
    await this.transactionService
      .updateTransactionStatus(transactionId, TStatus.PAYOUTERROR, details)
      .catch(() => undefined);
    if (localPayout?.reference) {
      await this.transitionPayout(
        localPayout.reference,
        PayoutStatus.FAILED,
        details,
      );
    }
  }

  private async applyResolvedStatus(
    local: any,
    mapped: EasyTransactLocalStatus,
    raw: unknown,
    upstreamStatus: string,
    options: { notify?: boolean } = {},
  ): Promise<{ payout: any; ignored?: string }> {
    const reference = String(local.reference);
    const transactionId = String(local.transactionId || '');

    if (mapped === 'successful') {
      if (local.status === PayoutStatus.SUCCESSFUL) {
        await this.reconcileTransactionWithTerminalPayout(local);
        return { payout: local };
      }
      if (local.status === PayoutStatus.FAILED) {
        await this.reconcileTransactionWithTerminalPayout(local);
        return { payout: local, ignored: 'already_failed' };
      }
      if (!transactionId) {
        throw new NotFoundException(
          `EasyTransact payout ${reference} has no transactionId`,
        );
      }

      const transaction = await this.transactionService.updateTransactionStatus(
        transactionId,
        TStatus.PAYOUTSUCCESS,
        raw,
      );
      if (
        options.notify !== false &&
        transaction?.status === TStatus.PAYOUTSUCCESS
      ) {
        this.notifySuccess(transaction);
      }
      const updated = await this.transitionPayout(
        reference,
        PayoutStatus.SUCCESSFUL,
        raw,
      );
      return { payout: updated ?? local };
    }

    if (mapped === 'failed' || mapped === 'cancelled') {
      const normalizedStatus = String(upstreamStatus || '').toUpperCase();
      if (local.status === PayoutStatus.SUCCESSFUL) {
        if (
          normalizedStatus === 'REVERSED' ||
          normalizedStatus === 'REFUNDED'
        ) {
          this.logger.warn(
            `EasyTransact ${normalizedStatus} for already successful payout ${reference}: manual reconciliation required`,
          );
          return {
            payout: local,
            ignored: `post_success_${normalizedStatus.toLowerCase()}`,
          };
        }
        return { payout: local, ignored: 'already_successful' };
      }
      if (local.status === PayoutStatus.FAILED) {
        await this.reconcileTransactionWithTerminalPayout(local);
        return { payout: local, ignored: 'already_failed' };
      }
      if (!transactionId) {
        throw new NotFoundException(
          `EasyTransact payout ${reference} has no transactionId`,
        );
      }

      const transaction = await this.transactionService.updateTransactionStatus(
        transactionId,
        TStatus.PAYOUTERROR,
        raw,
      );
      if (
        options.notify !== false &&
        transaction?.status === TStatus.PAYOUTERROR
      ) {
        void this.operationNotificationService
          .notifyAdminPayoutFailed(transaction)
          .catch(() => undefined);
      }
      const updated = await this.transitionPayout(
        reference,
        PayoutStatus.FAILED,
        raw,
      );
      return { payout: updated ?? local };
    }

    return { payout: local };
  }

  private async createPayoutRecord(data: {
    reference: string;
    txRef: string;
    transactionId: any;
    userId: any;
    type: 'bank' | 'mobile_money' | 'wallet';
    amount: number;
    sourceCurrency: string;
    destinationCurrency: string;
    accountBankCode?: string;
    accountNumber: string;
    narration: string;
    gatewayId: string;
  }): Promise<any> {
    const created = await this.payoutModel.create({
      ...data,
      provider: PayoutProvider.EASY_TRANSACT,
      status: PayoutStatus.PROCESSING,
      raw: { status: 'INITIATED_LOCAL' },
    });
    return created?.toObject?.() ?? created;
  }

  private async transitionPayout(
    reference: string,
    status: PayoutStatus,
    raw: unknown,
  ): Promise<any> {
    const updated = await this.payoutModel
      .findOneAndUpdate(
        {
          reference,
          status: { $nin: [PayoutStatus.SUCCESSFUL, PayoutStatus.FAILED] },
        },
        { status, raw },
        { new: true },
      )
      .exec();
    if (updated) return updated;
    return this.payoutModel.findOne({ reference }).exec();
  }

  private async updatePayoutRaw(
    reference: string,
    raw: unknown,
  ): Promise<void> {
    await this.payoutModel
      .findOneAndUpdate(
        {
          reference,
          status: { $nin: [PayoutStatus.SUCCESSFUL, PayoutStatus.FAILED] },
        },
        { raw },
        { new: true },
      )
      .exec();
  }

  private async loadGatewayForPayout(local: any): Promise<void> {
    await loadEasyTransactGateway({
      gatewayModel: this.gatewayModel,
      cryptService: this.cryptService,
      easyTransactService: this.easyTransactService,
      currency: this.resolveCurrency(local),
      gatewayId: local?.gatewayId,
    });
  }

  private resolveCurrency(source: any): string {
    return String(
      source?.receiverCurrency ||
        source?.destinationCurrency ||
        source?.sourceCurrency ||
        source?.senderCurrency ||
        'XAF',
    )
      .trim()
      .toUpperCase();
  }

  private resolvePayoutAmount(transaction: any): number {
    const raw =
      transaction?.transactionType === 'transfer'
        ? transaction?.receiverAmount
        : transaction?.estimation;
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new HttpException(
        { message: 'Invalid payout amount' },
        HttpStatus.BAD_REQUEST,
      );
    }
    return amount;
  }

  private resolvePayoutType(
    transaction: any,
  ): 'bank' | 'mobile_money' | 'wallet' {
    const method = String(transaction?.paymentMethod || '').toUpperCase();
    if (
      ['OM', 'ORANGEMONEY', 'MTN', 'MOBILEMONEY', 'MOBILE_MONEY'].includes(
        method,
      )
    ) {
      return 'mobile_money';
    }
    if (method === 'BANK') return 'bank';
    return 'wallet';
  }

  private resolveCountryCode(transaction: any, currency: string): string {
    const raw = String(transaction?.receiverCountryCode || '').trim();
    if (/^[A-Za-z]{2}$/.test(raw)) return raw.toUpperCase();
    if (/^[A-Za-z]{3}$/.test(raw)) {
      const iso2 = ISO3_TO_ISO2[raw.toUpperCase()];
      if (iso2) return iso2;
    }
    const digits = raw.replace(/\D/g, '');
    if (digits && DIAL_TO_ISO2[digits]) return DIAL_TO_ISO2[digits];

    const byCurrency = CURRENCY_TO_COUNTRY[currency];
    if (byCurrency) return byCurrency;

    const gatewayCountry = String(
      this.easyTransactService.getCountryCode() || '',
    )
      .trim()
      .toUpperCase();
    return /^[A-Z]{2}$/.test(gatewayCountry) ? gatewayCountry : 'CM';
  }

  private getErrorPayload(error: any): any {
    if (typeof error?.getResponse === 'function') {
      return error.getResponse();
    }
    return (
      error?.response?.data ?? {
        message: error?.message ?? 'EasyTransact payout failed',
      }
    );
  }

  private isAmbiguousError(details: any): boolean {
    return details?.code === 'EASY_TRANSACT_AMBIGUOUS';
  }

  /**
   * Un payout terminal peut rester désynchronisé de sa transaction (par ex.
   * transaction passée PAYOUTCLOSED par l'ancien cron avant la création du
   * payout). On répare la transaction sans rejouer les notifications si elle
   * est déjà au bon statut.
   */
  private async reconcileTransactionWithTerminalPayout(
    local: any,
  ): Promise<void> {
    const transactionId = String(local?.transactionId || '');
    if (!transactionId) return;
    const target =
      local.status === PayoutStatus.SUCCESSFUL
        ? TStatus.PAYOUTSUCCESS
        : TStatus.PAYOUTERROR;
    try {
      const before = await this.transactionService.findById(transactionId);
      if (!before || before.status === target) return;
      const transaction = await this.transactionService.updateTransactionStatus(
        transactionId,
        target,
        local.raw,
      );
      if (transaction?.status !== target) return;
      if (target === TStatus.PAYOUTSUCCESS) {
        this.notifySuccess(transaction);
      } else {
        void this.operationNotificationService
          .notifyAdminPayoutFailed(transaction)
          .catch(() => undefined);
      }
    } catch (error: any) {
      this.logger.warn(
        `Unable to reconcile transaction ${transactionId} from payout ${local?.reference}: ${error?.message || error}`,
      );
    }
  }

  private notifySuccess(transaction: any): void {
    if (!transaction) return;
    if (transaction.transactionType === 'transfer') {
      void this.operationNotificationService
        .notifyTransferSuccess(transaction)
        .catch(() => undefined);
    } else if (transaction.transactionType === 'withdrawal') {
      void this.operationNotificationService
        .notifyWithdrawalSuccess(transaction)
        .catch(() => undefined);
    }
  }

  private generateReference(): string {
    return `txPayout-${Date.now()}-${randomBytes(4).toString('hex')}`;
  }

  private toAlphanumeric(text: unknown): string {
    if (typeof text !== 'string') return '';
    return text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]/g, '')
      .trim();
  }
}
