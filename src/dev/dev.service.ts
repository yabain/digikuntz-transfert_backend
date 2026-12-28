/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomBytes } from 'crypto';
import { Dev } from './dev.schema';
import * as mongoose from 'mongoose';
import { TransactionService } from 'src/transaction/transaction.service';
import { PayinService } from 'src/payin/payin.service';
import { FlutterwaveService } from 'src/flutterwave/flutterwave.service';
import { PayinRouteService } from 'src/flutterwave/payin-route.service';
import { UserService } from 'src/user/user.service';
import { CryptService } from './crypt.service';
import { BalanceService } from 'src/balance/balance.service';
import { PayoutService } from 'src/payout/payout.service';
import { PaymentMethodService } from 'src/payment-method/payment-method.service';
import { SystemService } from 'src/system/system.service';
import { OrangeCmService } from 'src/orange-cm/orange-cm.service';
import { EasyTransactPayinService } from 'src/easy-transact/easy-transact-payin.service';
import { TStatus } from 'src/transaction/transaction.schema';
import { PayinStatus } from 'src/payin/payin.schema';
import { AuditLogService } from '../audit-log/audit-log.service';
import { isDirectChargeEnabled } from 'src/flutterwave/direct-charge.config';
import {
  MobileMoneyNetworkError,
  resolveMobileMoneyNetwork,
} from 'src/flutterwave/mobile-money-network.util';
import { ConfigService } from '@nestjs/config';

export enum AutoApproveMode {
  DISABLED = 'disabled',
  IMMEDIATE = 'instant',
  ONE_HOUR = 'one_hour',
}

@Injectable()
export class DevService {
  private readonly logger = new Logger(DevService.name);

  constructor(
    @InjectModel(Dev.name)
    private devModel: mongoose.Model<Dev>,
    private transactionService: TransactionService,
    private payinService: PayinService,
    private fwService: FlutterwaveService,
    private userService: UserService,
    private cryptService: CryptService,
    private balanceService: BalanceService,
    private payoutService: PayoutService,
    private paymentMethodService: PaymentMethodService,
    private auditLog: AuditLogService,
    private readonly config: ConfigService,
    private readonly payinRouteService?: PayinRouteService,
    private readonly systemService?: SystemService,
    private readonly orangeCmService?: OrangeCmService,
    private readonly easyTransactPayinService?: EasyTransactPayinService,
  ) { }

  async getDevDataById(devId): Promise<any> {
    let res = await this.devModel.findById(devId);
    if (!res) {
      return null;
    };

    return {
      id: res.id,
      userId: res.userId.toString(),
      status: res.status,
      webhookUrl: res.webhookUrl || '',
      fallbackUrl: res.fallbackUrl || '',
      secretKey: this.cryptService.decryptWithPassphrase(res.secretKey),
      publicKey: this.cryptService.decryptWithPassphrase(res.publicKey)
    };
  }

  async getDevDataByUserId(userId): Promise<any> {
    let res = await this.devModel.findOne({ userId });
    if (!res) {
      const create = await this.createDevData(userId, false, false);
      if (create) return create;
      return null;
    };

    return {
      id: res.id,
      userId: userId,
      status: res.status,
      webhookUrl: res.webhookUrl || '',
      fallbackUrl: res.fallbackUrl || '',
      secretKey: this.cryptService.decryptWithPassphrase(res.secretKey),
      publicKey: this.cryptService.decryptWithPassphrase(res.publicKey)
    };
  }

  async getDevDataByKey(userId, secretKey: string): Promise<any> {
    try {
      // const sKey = this.cryptService.encryptWithPassphrase(secretKey);
      const res = await this.devModel.findOne({ userId });
      if (!res) return null;
      if (this.cryptService.decryptWithPassphrase(res.secretKey) !== secretKey) return null;
      return {
        id: res.id,
        userId: res.userId.toString(),
        status: res.status,
        webhookUrl: res.webhookUrl || '',
        fallbackUrl: res.fallbackUrl || '',
        secretKey: this.cryptService.decryptWithPassphrase(res.secretKey),
        publicKey: this.cryptService.decryptWithPassphrase(res.publicKey)
      };
    } catch (error: any) {
      throw new ConflictException(error);
    }
  }

  async createDevData(userId, status: boolean = true, verifyExisting: boolean = true): Promise<any> {
    const verifUser = await this.verifyUserConditions(userId);
    if (!verifUser) return false;

    if (verifyExisting) {
      const dev = await this.devModel.findOne({ userId });
      if (dev) return {
        id: dev._id,
        status: dev.status,
        userId: dev.userId,
        webhookUrl: dev.webhookUrl || '',
        fallbackUrl: dev.fallbackUrl || '',
        secretKey: this.cryptService.decryptWithPassphrase(dev.secretKey),
        publicKey: this.cryptService.decryptWithPassphrase(dev.publicKey)
      };
    }

    try {
      const sKey = this.generateKey('SK');
      const pKey = this.generateKey('PK')
      let devData: any = {
        userId: userId.toString(),
        status,
        secretKey: this.cryptService.encryptWithPassphrase(sKey),
        publicKey: this.cryptService.encryptWithPassphrase(pKey),
      };
      const res = await this.devModel.create(devData);
      void this.auditLog.record({
        actorId: userId,
        action: 'api_key_generated',
        resourceType: 'dev',
        resourceId: String(res._id),
        metadata: { status },
      });
      return {
        id: res._id,
        status: res.status,
        userId: res.userId,
        webhookUrl: res.webhookUrl || '',
        fallbackUrl: res.fallbackUrl || '',
        secretKey: sKey,
        publicKey: pKey
      }
    } catch (error: any) {
      throw new ConflictException(error);
    }
  }

  async resetKey(userId): Promise<any> {
    const verifUser = await this.verifyUserConditions(userId);
    if (!verifUser) return false;
    try {
      const sKey = this.generateKey('SK');
      const pKey = this.generateKey('PK')
      const data = {
        secretKey: this.cryptService.encryptWithPassphrase(sKey),
        publicKey: this.cryptService.encryptWithPassphrase(pKey)
      };
      if (data) {
        const res = await this.devModel.findOneAndUpdate({ userId }, { ...data });
        if(!res) return null;
        void this.auditLog.record({
          actorId: userId,
          action: 'api_key_reset',
          resourceType: 'dev',
          resourceId: String(res._id),
        });
        return {
          id: res._id,
          status: res.status,
          userId: res.userId,
          webhookUrl: res.webhookUrl || '',
          fallbackUrl: res.fallbackUrl || '',
          secretKey: sKey,
          publicKey: pKey
        }
      } else return 'Error to reset key'
    } catch (error: any) {
      throw new ConflictException(error);
    }
  }

  async authKey(userId, secretKey: string, verifyStatus = true): Promise<any> {
    const verifUser = await this.verifyUserConditions(userId);
    if (!verifUser) return false;

    try {
      const res = await this.getDevDataByKey(userId, secretKey);
      if (!res) return false;
      if (verifyStatus && res.status === false) return false;
      return true;
    } catch (error: any) {
      throw new ConflictException(error);
    }
  }

  async verifyUserConditions(userId): Promise<boolean> {
    const user = await this.userService.getUserById(userId);
    if (!user) return false;
    if (user.accountType !== 'organisation' && user.isAdmin !== true) return false;
    if (user.isActive !== true) return false;
    if (user.verified !== true && user.isAdmin !== true) return false;
    return true;
  }

  async updateStatus(userId: string, status: boolean) {
    const verifUser = await this.verifyUserConditions(userId);
    if (!verifUser) return false;
    const devData = await this.getDevDataByUserId(userId);
    if (!devData) return 'no developer found with this id';
    if (devData.userId.toString() !== userId.toString()) return 'unauthorized';
    try {
      const res = await this.devModel.findByIdAndUpdate(devData.id, { status }, { new: true });
      if (!res) return 'error updating data';
      void this.auditLog.record({
        actorId: userId,
        action: 'api_key_status_updated',
        resourceType: 'dev',
        resourceId: devData.id,
        metadata: { status },
      });
      return {
        id: res.id,
        userId: res.userId.toString(),
        status: res.status,
        webhookUrl: res.webhookUrl || '',
        fallbackUrl: res.fallbackUrl || '',
        secretKey: this.cryptService.decryptWithPassphrase(res.secretKey),
        publicKey: this.cryptService.decryptWithPassphrase(res.publicKey)
      };
    }
    catch (error: any) {
      throw new ConflictException(error);
    }
  }

  generateKey(prefix = 'key'): string {
    return `${prefix}-${Date.now()}-${randomBytes(4).toString('hex')}`;
  }

  async updateWebhookUrl(userId: string, webhookUrl?: string): Promise<any> {
    const verifUser = await this.verifyUserConditions(userId);
    if (!verifUser) return false;
    const devData = await this.getDevDataByUserId(userId);
    if (!devData) return 'no developer found with this id';
    if (devData.userId.toString() !== userId.toString()) return 'unauthorized';

    const normalizedWebhookUrl = webhookUrl
      ? this.normalizeCallbackUrl(webhookUrl, 'webhookUrl')
      : '';

    try {
      const res = await this.devModel.findByIdAndUpdate(
        devData.id,
        { webhookUrl: normalizedWebhookUrl },
        { new: true },
      );
      if (!res) return 'error updating data';
      void this.auditLog.record({
        actorId: userId,
        action: 'webhook_url_updated',
        resourceType: 'dev',
        resourceId: devData.id,
        metadata: { webhookUrl: normalizedWebhookUrl },
      });
      return {
        id: res.id,
        userId: res.userId.toString(),
        status: res.status,
        webhookUrl: res.webhookUrl || '',
        fallbackUrl: res.fallbackUrl || '',
        secretKey: this.cryptService.decryptWithPassphrase(res.secretKey),
        publicKey: this.cryptService.decryptWithPassphrase(res.publicKey),
      };
    }
    catch (error: any) {
      throw new ConflictException(error);
    }
  }

  async updateFallbackUrl(userId: string, fallbackUrl?: string): Promise<any> {
    const verifUser = await this.verifyUserConditions(userId);
    if (!verifUser) return false;
    const devData = await this.getDevDataByUserId(userId);
    if (!devData) return 'no developer found with this id';
    if (devData.userId.toString() !== userId.toString()) return 'unauthorized';

    const normalizedFallbackUrl = fallbackUrl
      ? this.normalizeCallbackUrl(fallbackUrl, 'fallbackUrl')
      : '';

    try {
      const res = await this.devModel.findByIdAndUpdate(
        devData.id,
        { fallbackUrl: normalizedFallbackUrl },
        { new: true },
      );
      if (!res) return 'error updating data';
      void this.auditLog.record({
        actorId: userId,
        action: 'fallback_url_updated',
        resourceType: 'dev',
        resourceId: devData.id,
        metadata: { fallbackUrl: normalizedFallbackUrl },
      });
      return {
        id: res.id,
        userId: res.userId.toString(),
        status: res.status,
        webhookUrl: res.webhookUrl || '',
        fallbackUrl: res.fallbackUrl || '',
        secretKey: this.cryptService.decryptWithPassphrase(res.secretKey),
        publicKey: this.cryptService.decryptWithPassphrase(res.publicKey),
      };
    }
    catch (error: any) {
      throw new ConflictException(error);
    }
  }

  //// - Transaction requests
  async getTransactionData(transactionId: string, userId): Promise<any> {
    const transaction = await this.transactionService.findById(transactionId);
    return this.serializeTransactionForApi(transaction, userId);
  }

  /**
   * Variante de `getTransactionData` qui résout la transaction via son
   * `transactionRef` plutôt que son `_id`. Utilisée par les consommateurs
   * externes (Eat) qui poll la transaction par sa référence stable.
   */
  async getTransactionDataByRef(transactionRef: string, userId): Promise<any> {
    const transaction = await this.transactionService.findByTransactionRef(transactionRef);
    return this.serializeTransactionForApi(transaction, userId);
  }

  private async serializeTransactionForApi(transaction: any, userId: any): Promise<any> {
    if (!transaction) return 'no transaction found';
    if (!this.isUserInTransaction(transaction, userId)) return 'Unauthorized';

    let status: string = '';
    if (transaction.status === 'transaction_payin_pending') status = 'payin_pending'
    else if (transaction.status === 'transaction_payin_success') status = 'payin_success'
    else if (transaction.status === 'transaction_payin_error') status = 'payin_error'
    else if (transaction.status === 'transaction_payin_closed') status = 'payin_closed'
    else if (transaction.status === 'transaction_payout_pending') status = 'payout_pending'
    else if (transaction.status === 'transaction_payout_success') status = 'payout_success'
    else if (transaction.status === 'transaction_payout_error') status = 'payout_error'
    else if (transaction.status === 'transaction_payout_closed') status = 'payout_closed'
    else if (transaction.status === 'transaction_payout_rejected') status = 'payout_rejected'
    else return 'unknown transaction status';

    // Les statuts terminaux (succès/erreur/fermé/rejeté) n'ont pas besoin
    // d'être re-vérifiés côté Flutterwave — leur état est déjà figé en base
    // par l'admin ou la callback. Les apiPayouts n'ont pas de Payin associé
    // (créés via /dev/payout, débit direct du solde), donc on évite aussi de
    // chercher un objet Payin qui n'existe pas.
    const isTerminalStatus = (
      status === 'payout_success'
      || status === 'payout_error'
      || status === 'payout_closed'
      || status === 'payout_rejected'
      || status === 'payin_error'
      || status === 'payin_closed'
    );
    const isApiPayout = !!(transaction as any).isApiPayout;

    let payIn: any = '';
    if (
      !isTerminalStatus
      && !isApiPayout
      && transaction.status !== 'transaction_payin_success'
    ) {
      payIn = await this.payinService.getPayinByTransactionId(String(transaction._id));
      if (!payIn) return 'payin not found';
      if (transaction.status.includes('payin')) {
        // Vérifie le payin COURANT (son txRef). `transaction.txRef` n'existe pas
        // sur une charge directe : l'appel renvoyait alors 404 « Payin not found ».
        await this.fwService.verifyPayin(payIn.txRef || transaction.txRef);
        const refreshedPayin = await this.payinService.getPayinByTransactionId(String(transaction._id));
        if (refreshedPayin) payIn = refreshedPayin;
      } else if (transaction.status.includes('payout')) {
        // best-effort : si la vérification échoue (payout non trouvé côté
        // Flutterwave pour des transactions rejetées avant envoi), on ne
        // bloque pas la réponse — le statut local fait foi.
        try {
          await this.fwService.verifyPayout(transaction.txRef, true);
        } catch (error: any) {
          // eslint-disable-next-line no-console
          console.warn(
            `getTransactionData: verifyPayout(${transaction.txRef}) failed: ${error?.message || error}`,
          );
        }
      }
    }
    return {
      id: transaction._id,
      status: status,
      data: {
        estimation: transaction.estimation,
        transactionRef: transaction.transactionRef,
        invoiceTaxes: transaction.taxesAmount,
        paymentWithTaxes: transaction.paymentWithTaxes,
        raisonForTransfer: transaction.raisonForTransfer,
        receiverCurrency: transaction.receiverCurrency,
        transactionType: transaction.transactionType, // type 'apiCall'
        paymentLink: transaction.status !== 'transaction_payin_success' ? (payIn as any)?.raw?.data?.link : '',
        createdAt: transaction.createdAt,
        updatedAt: transaction.updatedAt,
      }
    }
  }

  async createPayoutTransaction(data: {
    amount: number;
    accountBankCode: string;
    accountNumber: string;
    receiverName: string;
    currency: string;
    narration?: string;
    callbackUrl?: string;
  }, userId: string): Promise<any> {
    const devData = await this.getDevDataByUserId(userId);
    // Pour un payout, il n'y a pas de redirection utilisateur (le `callbackUrl`
    // du body est réservé au flow payin pour rediriger après paiement
    // Flutterwave). L'URL de webhook pour les changements de statut vient
    // exclusivement de la config globale du dev (`devData.webhookUrl`).
    // Validation non bloquante : URL mal formée → warn + ignorée plutôt que
    // de tuer toute la transaction.
    const webhookUrl = this.safeNormalizeCallbackUrl(devData?.webhookUrl, 'webhookUrl');
    const user = await this.userService.getUserById(userId);
    if (!user) throw new ConflictException('user not found');
    const payoutAmount = Number(data.amount);
    if (!Number.isFinite(payoutAmount) || payoutAmount <= 0) {
      throw new ConflictException('Invalid payout amount');
    }

    // Rejet immédiat si le montant dépasse les limites de retrait pour la devise
    const payoutCurrency = data.currency || user.countryId?.currency || 'XAF';
    try {
      await this.transactionService.validateTransactionLimit(
        payoutAmount,
        payoutCurrency,
        'withdrawal',
      );
    } catch (error) {
      throw new HttpException(
        {
          message: error?.response?.message || `Transaction amount exceeds allowed withdrawal limits for ${payoutCurrency}`,
          code: 'LIMIT_EXCEEDED',
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    const balance = await this.balanceService.getBalanceByUserId(userId);
    if (balance.balance < payoutAmount) {
      throw new ConflictException('Insufficient balance');
    }

    const normalizedBankCode = (data.accountBankCode || '').toUpperCase();
    const txRef = this.payoutService.generateTxRef('txApiPayout');
    const transactionData: any = {
      transactionRef: this.transactionService.generateInRef(),
      txRef,
      estimation: payoutAmount,
      transactionType: 'apiCall',
      userId,
      senderId: userId,
      receiverId: userId,
      senderName: this.userService.showName(user),
      senderEmail: user.email,
      senderContact: user.phone,
      senderCountry: user.countryId.name,
      senderCurrency: user.countryId.currency,
      receiverName: data.receiverName,
      receiverAmount: payoutAmount,
      receiverCountry: user.countryId.name,
      receiverCurrency: data.currency,
      receiverCountryCode: user.countryId?.code,
      bankCode: normalizedBankCode,
      paymentMethod: normalizedBankCode,
      bankAccountNumber: data.accountNumber,
      raisonForTransfer: data.narration || 'API Payout',
      status: TStatus.PAYINSUCCESS,
      noFees: true,
      // Marque la transaction comme un retrait initié via API : permet aux
      // vues et notifications admin de l'inclure aux côtés des withdrawals
      // « natifs » sans changer le `transactionType` (rétro-compatibilité).
      isApiPayout: true,
      ...(webhookUrl && { callbackUrl: webhookUrl }),
    };

    // Ledger key = txRef: unique per attempt. A key derived from the request
    // Idempotency-Key would collide with a debit left behind by a compensated
    // attempt, and debitBalance rejects any currency mismatch with the user's own currency.
    // The payoutCurrency is already validated against the user's currency in the
    // compensation logic, so we use it directly here.
    const currency = payoutCurrency;
    await this.balanceService.debitBalance(userId, payoutAmount, currency, txRef);

    let savedTransaction: any;
    try {
      savedTransaction = await this.transactionService.createTransaction(transactionData);
      if (!savedTransaction) throw new ConflictException('Error saving transaction');
    } catch (error) {
      await this.refundUnsavedPayoutDebit({
        userId,
        amount: payoutAmount,
        currency,
        txRef,
        transactionRef: transactionData.transactionRef,
      });
      throw error;
    }
    void this.fwService.notifyAdminPayoutPending(savedTransaction).catch((error) => {
      console.error('API payout admin notification failed:', error?.message || error);
    });

    void this.auditLog.record({
      actorId: userId,
      action: 'api_payout_created',
      resourceType: 'transaction',
      resourceId: String(savedTransaction._id),
      metadata: { amount: payoutAmount, currency: payoutCurrency, txRef },
    });

    return {
      id: savedTransaction._id,
      status: 'payout_pending',
      data: {
        estimation: savedTransaction.estimation,
        transactionRef: savedTransaction.transactionRef,
        invoiceTaxes: savedTransaction.taxesAmount,
        paymentWithTaxes: savedTransaction.paymentWithTaxes,
        raisonForTransfer: savedTransaction.raisonForTransfer,
        receiverCurrency: savedTransaction.receiverCurrency,
        transactionType: savedTransaction.transactionType,
        isApiPayout: savedTransaction.isApiPayout,
        createdAt: savedTransaction.createdAt,
        updatedAt: savedTransaction.updatedAt,
      },
    };
  }

  /**
   * Gives back a payout debit whose transaction was not saved. Skipped when a
   * transaction with the same transactionRef exists (it was saved despite the
   * error, so the debit stands). The refund has its own ledger key, so it never
   * collides with the debit key. Never throws: the caller rethrows the original error.
   */
  private async refundUnsavedPayoutDebit(params: {
    userId: string;
    amount: number;
    currency: string;
    txRef: string;
    transactionRef: string;
  }): Promise<void> {
    const { userId, amount, currency, txRef, transactionRef } = params;
    try {
      await this.transactionService.findByTransactionRef(transactionRef);
      this.logger.error(
        `API payout ${txRef}: transaction ${transactionRef} was saved despite the error; debit kept.`,
      );
      return;
    } catch (error: any) {
      if (!(error instanceof NotFoundException)) {
        this.logger.error(
          `API payout ${txRef}: could not check whether transaction ${transactionRef} was saved; debit NOT refunded, manual reconciliation required (${error?.message || error}).`,
        );
        return;
      }
    }

    try {
      await this.balanceService.creditBalance(
        userId,
        amount,
        currency,
        `api-payout-refund:${txRef}`,
      );
      this.logger.warn(
        `API payout ${txRef}: transaction not saved; debit of ${amount} ${currency} refunded to user ${userId}.`,
      );
    } catch (error: any) {
      this.logger.error(
        `API payout ${txRef}: REFUND FAILED for ${amount} ${currency} to user ${userId}; manual reconciliation required (${error?.message || error}).`,
      );
    }
  }

  private autoApproveMode: AutoApproveMode = AutoApproveMode.DISABLED;

  getAutoApproveState(): AutoApproveMode {
    return this.autoApproveMode;
  }

  setAutoApproveState(mode?: AutoApproveMode): AutoApproveMode {
    this.autoApproveMode = mode ?? AutoApproveMode.DISABLED;
    return this.autoApproveMode;
  }

  async createPayinTransaction(transactionData: any, userId): Promise<any> {
    // Rejet immédiat si le montant dépasse les limites d'encaissement pour la devise
    const depositAmount = Number(transactionData.estimation);
    if (Number.isFinite(depositAmount) && depositAmount > 0) {
      try {
        await this.transactionService.validateTransactionLimit(
          depositAmount,
          transactionData.senderCurrency || transactionData.receiverCurrency || 'XAF',
          'deposit',
        );
      } catch (error) {
        // Pas de création de transaction, rejet immédiat
        throw new HttpException(
          {
            message: error?.response?.message || 'Transaction amount exceeds allowed limits',
            code: 'LIMIT_EXCEEDED',
          },
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    // Récupérer devData pour obtenir le fallbackUrl optionnel
    const devData = await this.getDevDataByUserId(userId);

    // Utiliser le callbackUrl de la requête si fourni, sinon le fallbackUrl du dev si défini
    const requestCallbackUrl = transactionData?.callbackUrl
      ? this.normalizeCallbackUrl(transactionData.callbackUrl, 'callbackUrl')
      : undefined;
    const fallbackUrl = devData?.fallbackUrl
      ? this.safeNormalizeCallbackUrl(devData.fallbackUrl, 'fallbackUrl')
      : undefined;
    const flutterwaveCallbackUrl = requestCallbackUrl ?? fallbackUrl;

    if (flutterwaveCallbackUrl) {
      transactionData.redirectUrl = flutterwaveCallbackUrl;
    } else {
      delete transactionData.redirectUrl;
    }

    // Configurer le callbackUrl de la transaction pour le webhook (webhookUrl du dev)
    const webhookUrl = devData?.webhookUrl
      ? this.normalizeCallbackUrl(devData.webhookUrl, 'webhookUrl')
      : undefined;

    if (webhookUrl) {
      transactionData.callbackUrl = webhookUrl;
    } else {
      delete transactionData.callbackUrl;
    }

    // Déterminer qui paie les charges selon l'organisation propriétaire de la clé API
    const devUser = await this.userService.getUserById(userId).catch(() => null);
    const requestedPayer = transactionData?.commissionPayer;
    const commissionPayer =
      requestedPayer === 'customer' || requestedPayer === 'organization'
        ? requestedPayer
        : devUser?.commissionPayer === 'organization'
          ? 'organization'
          : 'customer';
    transactionData.commissionPayer = commissionPayer;

    const createPayin = await this.fwService.createPayin(transactionData, userId);

    const transaction = await this.transactionService.findById(
      String(createPayin.transactionId),
    );

    const statusMap: Record<string, string> = {
      transaction_payin_pending: 'payin_pending',
      transaction_payin_success: 'payin_success',
      transaction_payin_error: 'payin_error',
      transaction_payin_closed: 'payin_closed',
      transaction_payout_pending: 'payout_pending',
      transaction_payout_success: 'payout_success',
      transaction_payout_error: 'payout_error',
      transaction_payout_closed: 'payout_closed',
      transaction_payout_rejected: 'payout_rejected',
    };

    void this.auditLog.record({
      actorId: userId,
      action: 'api_payin_created',
      resourceType: 'transaction',
      resourceId: String(transaction._id),
      metadata: { amount: depositAmount, currency: transactionData.senderCurrency || 'XAF' },
    });

    return {
      id: transaction._id,
      status: statusMap[transaction.status] ?? transaction.status,
      data: {
        estimation: transaction.estimation,
        transactionRef: transaction.transactionRef,
        invoiceTaxes: transaction.taxesAmount,
        paymentWithTaxes: transaction.paymentWithTaxes,
        raisonForTransfer: transaction.raisonForTransfer,
        receiverCurrency: transaction.receiverCurrency,
        transactionType: transaction.transactionType,
        paymentLink: createPayin?.redirect_url,
        createdAt: transaction.createdAt,
        updatedAt: transaction.updatedAt,
      },
    };
  }

  async createDirectPayinTransaction(data: any, userId): Promise<any> {
    // Normalise les conventions de nommage du payload. L'API documente
    // `userPhone`/`userEmail`/`senderName`/`userCountry` (cf. doc `/dev/direct-charge`),
    // mais la couche de débit lit `phone`/`email`/`name`/`country`. Sans cette
    // normalisation, `customerEmail`/`phone` restaient vides → ValidationError
    // Mongoose 500 avant tout débit Flutterwave, et aucun SMS n'était émis.
    const pay = (v: any) => (v === undefined || v === null ? undefined : v);
    data.phone = pay(data.phone ?? data.userPhone);
    data.email = pay(data.email ?? data.userEmail);
    data.name = pay(data.name ?? data.senderName);
    data.country = pay(data.country ?? data.userCountry);
    // Le flux développeur pousse une VRAIE demande de débit : il doit donc être
    // fermé par le même levier que le reste. Sans ce contrôle,
    // `DIRECT_CHARGE_ENABLED=false` ne « tuait » pas réellement les débits
    // directs tant que la route de test restait joignable.
    if (!isDirectChargeEnabled(this.config)) {
      throw new ServiceUnavailableException({
        message: 'Direct mobile-money charge is currently disabled.',
        code: 'DIRECT_CHARGE_DISABLED',
      });
    }

    const depositAmount = Number(data.estimation);
    if (Number.isFinite(depositAmount) && depositAmount > 0) {
      try {
        await this.transactionService.validateTransactionLimit(
          depositAmount,
          data.currency || 'XAF',
          'deposit',
        );
      } catch (error) {
        throw new HttpException(
          {
            message: error?.response?.message || 'Transaction amount exceeds allowed limits',
            code: 'LIMIT_EXCEEDED',
          },
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    // Routage de la méthode d'encaissement pour /dev/direct-charge.
    // 1. L'opérateur du numéro est dérivé (ORANGEMONEY / MTN / …). Si une méthode
    //    par défaut est configurée pour la paire (devise, opérateur) — admin →
    //    config direct-charge —, elle est utilisée en priorité (choix admin).
    // 2. Sinon, sans `paymentMethodCode`, l'opérateur du numéro choisit la
    //    méthode active Flutterwave. Un `paymentMethodCode` explicite reste
    //    accepté et validé comme avant.
    // Une méthode configurée native (orange_cm / mtn_cm) routée via
    // `PayinRouteService.resolve` ; une méthode Flutterwave via le chemin
    // historique direct.
    let operator: string | undefined;
    try {
      operator = resolveMobileMoneyNetwork({
        phone: data.phone,
        currency: String(data.currency || '').toUpperCase(),
      }).network;
    } catch {
      // Numéro/opérateur non résolu : pas de config (devise, opérateur)
      // applicable → on laisse le chemin historique gérer l'erreur.
      operator = undefined;
    }

    const configuredDefault =
      operator && this.systemService
        ? await this.resolveDirectChargeDefaultMethod(data.currency, operator)
        : null;

    if (configuredDefault && configuredDefault.gatewayType !== 'flutterwave') {
      // Voie native (orange_cm / mtn_cm / easy_transact) configurée par
      // l'admin : le routage centralisé gère persist-then-charge + push +
      // réconciliation. Les bornes de la méthode s'appliquent aussi à ces voies.
      if (!this.payinRouteService) {
        throw new HttpException(
          { message: 'Native direct charge router unavailable' },
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      this.assertAmountWithinMethodLimits(
        configuredDefault.method,
        Number(data.estimation),
      );
      return this.routeNativeDirectCharge(
        {
          ...data,
          country: data.country || '',
        },
        userId,
        configuredDefault.gatewayType as
          | 'orange_cm'
          | 'mtn_cm'
          | 'easy_transact',
        configuredDefault.gatewayId,
        String(configuredDefault.method?.code || ''),
      );
    }

    // Méthode finalement retenue pour un débit Flutterwave (configurée par
    // l'admin OU résolue par opérateur / paymentMethodCode).
    const method: any = configuredDefault
      ? configuredDefault.method
      : data.paymentMethodCode
        ? await this.findRequestedDirectPayinMethod(data.paymentMethodCode, data.currency)
        : await this.resolveActiveDirectPayinMethod(data.currency, data.phone);
    this.assertAmountWithinMethodLimits(method, Number(data.estimation));
    // Frais : le flux développeur facture le taux SYSTÈME (`invoiceTaxes`),
    // pas le taux de la méthode. `method` ne sert ici qu'à valider la devise,
    // le sens payin et les bornes ; on ne pose donc aucun override de taux.
    const network = String(method.code).toUpperCase();

    let callbackUrl: string | undefined = data.callbackUrl
      ? this.normalizeCallbackUrl(data.callbackUrl, 'callbackUrl')
      : undefined;

    const devData = await this.getDevDataByUserId(userId);
    const webhookUrl = devData?.webhookUrl
      ? this.normalizeCallbackUrl(devData.webhookUrl, 'webhookUrl')
      : undefined;

    // Si pas de callbackUrl dans la requête, utiliser le fallbackUrl du dev
    if (!callbackUrl && devData?.fallbackUrl) {
      const fallbackCallbackUrl = this.safeNormalizeCallbackUrl(devData.fallbackUrl, 'fallbackUrl');
      if (fallbackCallbackUrl) {
        callbackUrl = fallbackCallbackUrl;
      }
    }

    const txRef = this.payinService.generateTxRef('txDirect');

    const directUser = await this.userService.getUserById(userId).catch(() => null);
    const requestedDirectPayer = (data as any)?.commissionPayer;
    const directCommissionPayer =
      requestedDirectPayer === 'customer' || requestedDirectPayer === 'organization'
        ? requestedDirectPayer
        : directUser?.commissionPayer === 'organization'
          ? 'organization'
          : 'customer';

    const transactionData = {
      transactionRef: this.transactionService.generateInRef(),
      estimation: data.estimation,
      transactionType: 'apiCall',
      userId,
      senderId: userId,
      senderName: 'API Call: ' + (data.name || 'Customer'),
      senderEmail: data.email || '',
      senderContact: data.phone,
      senderCountry: data.country || '',
      senderCurrency: data.currency,
      receiverId: userId,
      receiverName: data.name || 'Customer',
      receiverEmail: data.email || '',
      receiverContact: data.phone,
      receiverCurrency: data.currency,
      status: TStatus.PAYINPENDING,
      // Canal initial : charge directe. Passe à `hosted` si elle est refusée
      // (voir `TransactionService.markPayinModeHosted`).
      payinMode: 'direct',
      commissionPayer: directCommissionPayer,
      ...(callbackUrl && { callbackUrl }),
      ...(webhookUrl && { callbackUrl: webhookUrl }),
    };

    const savedTransaction =
      await this.transactionService.createTransaction(transactionData);

    const amount = Number(savedTransaction.paymentWithTaxes);

    // Persist the pending payin BEFORE charging. The hosted `createPayin` used
    // here previously also opened a checkout session at Flutterwave
    // (`POST /v3/payments`), so one direct charge produced TWO payment intents
    // and the charge's id was never stored.
    await this.payinService.createPendingPayin({
      txRef,
      amount,
      currency: data.currency,
      customerEmail: data.email || '',
      customerName: data.name || 'Customer',
      transactionId: savedTransaction._id,
      userId,
      channel: 'mobile_money',
      meta: { flow: 'direct_charge' },
    });

    let chargeResult: any;
    try {
      chargeResult = await this.fwService.directMobileMoneyCharge({
        amount,
        currency: data.currency,
        phone: data.phone,
        email: data.email || '',
        name: data.name,
        network,
        txRef,
        flow: 'direct_charge',
      });
    } catch (error: any) {
      await this.fwService.recordChargeFailure(
        txRef,
        String(savedTransaction._id),
        error,
      );

      // Refus explicite de Flutterwave : ouvrir immédiatement le checkout
      // hébergé sur la même transaction et renvoyer son lien.
      const fallback = await this.fwService.fallbackToHostedAfterDirectRefusal({
        transactionData,
        savedTransaction,
        userId,
        directTxRef: txRef,
        error,
        flow: 'direct_charge',
        redirectUrl: callbackUrl,
      });
      if (fallback) {
        return this.buildDirectFallbackResponse(savedTransaction, fallback, {
          currency: data.currency,
          paymentMethodCode: method.code,
        });
      }

      throw error;
    }

    const { status: chargePayinStatus, flwTxId } =
      await this.fwService.recordChargeResult(
        txRef,
        String(savedTransaction._id),
        chargeResult,
      );

    if (flwTxId) {
      try {
        await this.transactionService.updateTransactionFlwTxId(
          String(savedTransaction._id),
          flwTxId,
        );
      } catch (error: any) {
        this.logger.warn(
          `Could not attach Flutterwave id ${flwTxId} to transaction ${String(
            savedTransaction._id,
          )}: ${error?.message ?? 'unknown error'}`,
        );
      }
    }

    if (chargePayinStatus === PayinStatus.SUCCESSFUL) {
      // Same guarded, idempotent claim path as the webhook and the public API.
      await this.fwService.processSuccessfulPayin(
        savedTransaction,
        String(savedTransaction._id),
      );
    }

    if (
      chargePayinStatus === PayinStatus.FAILED ||
      chargePayinStatus === PayinStatus.CANCELLED
    ) {
      const fallback = await this.fwService.fallbackToHostedAfterDirectRefusal({
        transactionData,
        savedTransaction,
        userId,
        directTxRef: txRef,
        chargeEnvelope: chargeResult,
        flow: 'direct_charge',
        redirectUrl: callbackUrl,
      });
      if (fallback) {
        return this.buildDirectFallbackResponse(savedTransaction, fallback, {
          currency: data.currency,
          paymentMethodCode: method.code,
        });
      }
    }

    void this.auditLog.record({
      actorId: userId,
      action: 'api_direct_payin_created',
      resourceType: 'transaction',
      resourceId: String(savedTransaction._id),
      metadata: { amount: depositAmount, currency: data.currency, txRef, network: network || null },
    });

    return this.buildDevDirectResponse(savedTransaction, {
      currency: data.currency,
      paymentMethodCode: method.code,
      txRef,
    });
  }

  /**
   * Méthode demandée explicitement par `paymentMethodCode` (comportement historique).
   *
   * @param {string} paymentMethodCode - Code de la méthode demandée.
   * @param {string} currency - Devise du payload, doit correspondre à la méthode.
   * @returns {Promise<any>} - La méthode validée (existante, même devise, active).
   */
  private async findRequestedDirectPayinMethod(
    paymentMethodCode: string,
    currency: string,
  ): Promise<any> {
    const code = String(paymentMethodCode).toUpperCase();
    const method = await this.paymentMethodService.findByCode(code);
    if (!method) {
      throw new HttpException(
        { message: `Payment method '${code}' not found`, code: 'METHOD_NOT_FOUND' },
        HttpStatus.NOT_FOUND,
      );
    }
    if (String(method.currency).toUpperCase() !== String(currency).toUpperCase()) {
      throw new HttpException(
        {
          message: `Currency mismatch: method '${code}' is for ${method.currency}, not ${currency}`,
          code: 'CURRENCY_MISMATCH',
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!method.statusPayin) {
      throw new HttpException(
        { message: `Payment method '${code}' is not available for payin`, code: 'METHOD_DISABLED' },
        HttpStatus.BAD_REQUEST,
      );
    }
    return method;
  }

  /**
   * Choisit la méthode d'encaissement à utiliser pour une devise.
   *
   * Candidats : méthodes ACTIVES en payin pour la devise, rattachées à une
   * passerelle Flutterwave (la charge directe passe par Flutterwave). Parmi
   * celles-ci, on retient celle dont le code correspond à l'opérateur du numéro
   * (ex. 691224472 → ORANGEMONEY). Le numéro fait autorité, comme dans le
   * constructeur de charge.
   *
   * @param {string} currency - Devise ISO du payload.
   * @param {string} phone - Numéro du payeur.
   * @returns {Promise<any>} - La méthode retenue.
   * @throws {HttpException} 400 `NO_ACTIVE_PAYIN_METHOD` ou code du résolveur.
   */
  private async resolveActiveDirectPayinMethod(
    currency: string,
    phone: string,
  ): Promise<any> {
    const currencyCode = String(currency || '').trim().toUpperCase();
    const candidates = (
      await this.paymentMethodService.findActivePayinByCurrency(currencyCode)
    ).filter((m: any) => m?.gatewayId?.type === 'flutterwave');

    if (candidates.length === 0) {
      throw new HttpException(
        {
          message: `No active payin method for currency ${currencyCode || '(empty)'}`,
          code: 'NO_ACTIVE_PAYIN_METHOD',
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    let operator: string;
    try {
      operator = resolveMobileMoneyNetwork({ phone, currency: currencyCode }).network;
    } catch (error: unknown) {
      if (error instanceof MobileMoneyNetworkError) {
        throw new HttpException(
          { message: error.message, code: error.code, details: error.details },
          HttpStatus.BAD_REQUEST,
        );
      }
      throw error;
    }

    const method = candidates.find(
      (m: any) => String(m.code).toUpperCase() === operator,
    );
    if (!method) {
      throw new HttpException(
        {
          message: `No active payin method for ${currencyCode} matches operator ${operator}`,
          code: 'NO_ACTIVE_PAYIN_METHOD',
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    return method;
  }

  /**
   * Résout la méthode de paiement par défaut configurée pour une paire
   * (devise, opérateur) — config admin direct-charge. Si présente, charge la
   * méthode et renvoie son `gatewayType` (flutterwave | orange_cm | mtn_cm).
   * @returns `null` si aucune méthode par défaut n'est configurée pour cette paire.
   */
  private async resolveDirectChargeDefaultMethod(
    currency: string,
    operator: string,
  ): Promise<{ method: any; gatewayType: string; gatewayId?: string } | null> {
    const currencyCode = String(currency || '').trim().toUpperCase();
    const operatorUpper = String(operator || '').trim().toUpperCase();
    if (!this.systemService) return null;

    let rows: { currency: string; operator: string; paymentMethodId: string }[];
    try {
      rows = await this.systemService.getDirectChargePayinMethods();
    } catch {
      return null;
    }

    const row = (rows || []).find(
      (r) => r.currency === currencyCode && r.operator === operatorUpper,
    );
    if (!row?.paymentMethodId) return null;

    try {
      const method = await this.paymentMethodService.findById(row.paymentMethodId);
      if (!method || method.statusPayin !== true) {
        throw new HttpException(
          {
            message: `Configured default payin method for ${currencyCode}/${operatorUpper} is not active for payin`,
            code: 'CONFIGURED_METHOD_DISABLED',
          },
          HttpStatus.BAD_REQUEST,
        );
      }
      const gatewayType = String((method as any)?.gatewayId?.type || '').toLowerCase();
      if (!['flutterwave', 'orange_cm', 'mtn_cm', 'easy_transact'].includes(gatewayType)) {
        throw new HttpException(
          {
            message: `Configured default payin method for ${currencyCode}/${operatorUpper} has unsupported gateway`,
            code: 'CONFIGURED_METHOD_UNSUPPORTED_GATEWAY',
          },
          HttpStatus.BAD_REQUEST,
        );
      }
      const gatewayId = (method as any)?.gatewayId?._id
        ? String((method as any).gatewayId._id)
        : (method as any)?.gatewayId
          ? String((method as any).gatewayId)
          : undefined;
      return { method, gatewayType, gatewayId };
    } catch (error: any) {
      if (error instanceof NotFoundException) {
        throw new HttpException(
          {
            message: `Configured default payin method for ${currencyCode}/${operatorUpper} no longer exists`,
            code: 'CONFIGURED_METHOD_NOT_FOUND',
          },
          HttpStatus.BAD_REQUEST,
        );
      }
      throw error;
    }
  }

  /**
   * Route un direct-charge `/dev` vers une voie NATIVE (orange_cm / mtn_cm /
   * easy_transact) via le routage centralisé `PayinRouteService.resolve`
   * (persist-then-charge + push + réconciliation native). La réponse est ramenée
   * au format historique `/dev/direct-charge` (`{ id, status, data }`).
   */
  private async routeNativeDirectCharge(
    data: any,
    userId: any,
    gatewayType: 'orange_cm' | 'mtn_cm' | 'easy_transact',
    gatewayId?: string,
    methodCode?: string,
  ): Promise<any> {
    if (!this.payinRouteService) {
      throw new HttpException(
        { message: 'Native direct charge router unavailable' },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    // Alignement sur le chemin Flutterwave historique : le callbackUrl de la
    // transaction doit porter le webhookUrl du dev (notification serveur-à-
    // serveur du statut aux apps externes), et la commission payeur doit être
    // résolue. Sans `callbackUrl`, TransactionService.sendCallback est
    // silencieux → l'app externe ne reçoit jamais la mise à jour de statut.
    let callbackUrl: string | undefined = data.callbackUrl
      ? this.normalizeCallbackUrl(data.callbackUrl, 'callbackUrl')
      : undefined;
    const devData = await this.getDevDataByUserId(userId);
    const webhookUrl = devData?.webhookUrl
      ? this.normalizeCallbackUrl(devData.webhookUrl, 'webhookUrl')
      : undefined;
    if (!callbackUrl && devData?.fallbackUrl) {
      const fallbackCallbackUrl = this.safeNormalizeCallbackUrl(devData.fallbackUrl, 'fallbackUrl');
      if (fallbackCallbackUrl) callbackUrl = fallbackCallbackUrl;
    }

    const directUser = await this.userService.getUserById(userId).catch(() => null);
    const requestedDirectPayer = (data as any)?.commissionPayer;
    const directCommissionPayer =
      requestedDirectPayer === 'customer' || requestedDirectPayer === 'organization'
        ? requestedDirectPayer
        : directUser?.commissionPayer === 'organization'
          ? 'organization'
          : 'customer';

    const transactionData = {
      estimation: data.estimation,
      transactionType: 'apiCall',
      userId,
      senderId: userId,
      senderName: 'API Call: ' + (data.name || 'Customer'),
      senderEmail: data.email || '',
      senderContact: data.phone,
      senderCurrency: data.currency,
      receiverId: userId,
      receiverName: data.name || 'Customer',
      receiverEmail: data.email || '',
      receiverContact: data.phone,
      receiverCurrency: data.currency,
      status: TStatus.PAYINPENDING,
      payinMode: 'direct',
      transactionRef: this.transactionService.generateInRef(),
      commissionPayer: directCommissionPayer,
      ...(gatewayId ? { gatewayId } : {}),
      // Le callbackUrl de la transaction porte le webhookUrl du dev : le flux
      // API notifie les apps externes à chaque changement de statut.
      ...(webhookUrl && { callbackUrl: webhookUrl }),
    };

    const result = await this.payinRouteService.resolve(
      transactionData,
      {
        method: 'mobile_money',
        phone: String(data.phone || '').replace(/^00/, ''),
        email: data.email || '',
        name: data.name || 'Customer',
        // Le résolveur natif attend l'ISO2 (ex. 'CM'), pas le nom complet
        // (ex. 'CAMEROON') fourni par le payload /dev/direct-charge.
        country: this.normalizeCountryToIso2(data.country) || 'CM',
        gatewayType,
      },
      {
        flow: 'transfer' as any,
        userId,
        meta: {
          transactionType: 'apiCall',
          flow: gatewayType === 'easy_transact' ? 'easy_transact' : 'native_cm',
          source: '/dev/direct-charge',
        },
        label: 'DevAPI Direct-Charge',
      },
    );

    // Construit la réponse /dev/direct-charge à partir du résultat natif.
    const txRef = result?.txRef || '';
    const provider = String(result?.provider || gatewayType);
    let chargeStatus = result?.chargeStatus || 'pending';

    // Récupère la transaction persistée pour le format historique.
    let savedTransaction: any = null;
    if (result?.transactionId) {
      try {
        savedTransaction = await this.transactionService.findById(
          String(result.transactionId),
        );
      } catch {
        savedTransaction = null;
      }
    }

    // Réponse IMMÉDIATE : l'initiation d'encaissement est complète, on répond
    // `pending` sans bloquer la requête sur la confirmation Orange.
    //
    // Puis on démarre un polling ASYNCHRONE en arrière-plan (toutes les 5s,
    // pendant au plus ~30s) : dès qu'Orange confirme `SUCCESSFUL`, on marque le
    // payin terminal et on crédite le solde IMMÉDIATEMENT (chemin idempotent
    // `processSuccessfulPayin`). Si la confirmation dépasse 30s, on laisse le
    // cron natif (30s) poursuivre en filet de sécurité (idempotent).
    if (
      chargeStatus === 'pending' &&
      !result?.redirect_url &&
      gatewayType === 'orange_cm' &&
      this.orangeCmService &&
      txRef
    ) {
      let payToken = '';
      try {
        const payin = await this.payinService.getPayinByTxRef(txRef);
        payToken = String(payin?.meta?.payToken || '');
      } catch {
        payToken = '';
      }
      if (payToken) {
        const transactionId = result?.transactionId
          ? String(result.transactionId)
          : savedTransaction?._id
            ? String(savedTransaction._id)
            : '';
        // Polling en arrière-plan, ne bloque pas la réponse HTTP.
        void this.runQuickNativePoll({
          payToken,
          txRef,
          transactionId,
          savedTransaction,
        });
      }
    }

    // EasyTransact : même schéma de polling rapide (5s × 6) via la
    // réconciliation centrale (statut → terminal → crédit idempotent).
    if (
      chargeStatus === 'pending' &&
      !result?.redirect_url &&
      gatewayType === 'easy_transact' &&
      this.easyTransactPayinService &&
      txRef
    ) {
      void this.runQuickEasyTransactPoll({ txRef });
    }

    const base = savedTransaction
      ? savedTransaction
      : {
          _id: result?.transactionId,
          status: 'transaction_payin_pending',
          estimation: String(data.estimation ?? ''),
          transactionRef: txRef,
          taxesAmount: '0',
          paymentWithTaxes: String(data.estimation ?? ''),
          invoiceTaxes: '0',
          createdAt: new Date(),
          updatedAt: new Date(),
        };

    return this.buildDevDirectResponse(base, {
      currency: data.currency,
      paymentMethodCode:
        methodCode ||
        (gatewayType === 'orange_cm'
          ? 'ORANGEMONEY'
          : gatewayType === 'mtn_cm'
            ? 'MTN'
            : 'MOBILE_MONEY'),
      provider,
      txRef,
      chargeStatus,
      payinMode: gatewayType === 'easy_transact' ? 'easy_transact' : 'native_cm',
      // Propage le repli hébergé exactement comme le chemin Flutterwave
      // historique : quand la charge est refusée (pré-charge) et qu'un checkout
      // hébergé est ouvert, le client API doit recevoir le lien de paiement sur
      // lequel rediriger le payeur — pas seulement « pending ».
      ...(result?.redirect_url
        ? {
            paymentLink: result.redirect_url,
            redirect_url: result.redirect_url,
          }
        : {}),
      ...(result?.fallback ? { fallback: result.fallback } : {}),
      ...(result?.directCharge ? { directCharge: result.directCharge } : {}),
    });
  }

  /**
   * Polling ASYNCHRONE de confirmation d'un direct-charge natif Orange CM.
   * Ne bloque PAS la requête HTTP : il tourne toutes les 5s, pendant au plus
   * ~30s (6 tentatives), et s'arrête dès confirmation. À l'issue (confirmation
   * ou expiration), le cron natif prend le relais en filet idempotent.
   *
   * Une confirmation `SUCCESSFUL` marque le payin terminal puis crédite via
   * `processSuccessfulPayin` (claim atomique + clés uniques → aucun double
   * crédit, qu'importe que le polling, le cron ou le webhook s'exécutent).
   */
  private async runQuickNativePoll(params: {
    payToken: string;
    txRef: string;
    transactionId: string;
    savedTransaction: any;
  }): Promise<void> {
    const QUICK_POLL_INTERVAL_MS = 5_000;
    const QUICK_POLL_MAX_ATTEMPTS = 6; // ~30s max
    let attempts = 0;

    return new Promise<void>((resolve) => {
      const tick = async (): Promise<void> => {
        attempts += 1;
        try {
          const remote = await this.orangeCmService!.getStatus(params.payToken);
          const mapped = OrangeCmService.mapStatusToLocal(remote.status);
          if (mapped === 'successful') {
            // Confirmation prouvée : terminal + crédit immédiat.
            try {
              await this.payinService.markNativeCmTerminal(
                params.txRef,
                PayinStatus.SUCCESSFUL,
                { raw: remote.data ?? remote },
              );
            } catch {
              // best-effort : le cron re-marquera si besoin
            }
            if (params.transactionId) {
              try {
                await this.fwService.processSuccessfulPayin(
                  params.savedTransaction ?? { _id: params.transactionId },
                  params.transactionId,
                );
              } catch (err: any) {
                this.logger.warn(
                  `Native poll: credit failed (${err?.message ?? err}); cron will retry`,
                );
              }
            }
            clearInterval(timer);
            resolve();
            return;
          }
          if (mapped === 'failed' || mapped === 'cancelled') {
            // Échec confirmé : on arrête, le cron finalisera l'état.
            clearInterval(timer);
            resolve();
            return;
          }
        } catch {
          // Erreur transitoire de statut : on retente au prochain tick.
        }
        if (attempts >= QUICK_POLL_MAX_ATTEMPTS) {
          // 30s écoulées : on laisse le cron natif poursuivre (idempotent).
          clearInterval(timer);
          resolve();
        }
      };

      const timer = setInterval(tick, QUICK_POLL_INTERVAL_MS);
      timer.unref?.();
      // Première vérification immédiate (pas d'attente de 5s au démarrage).
      void tick();
    });
  }

  /**
   * Polling ASYNCHRONE de confirmation d'un direct-charge EasyTransact.
   * Même cadence que le polling Orange (toutes les 5s, 6 tentatives max ~30s) et
   * même garantie d'idempotence : la réconciliation centrale
   * (`EasyTransactPayinService.reconcilePayin`) interroge le statut, écrit le
   * terminal avec la garde `pending` et crédite via `processSuccessfulPayin`.
   * Au-delà de 30s, le cron EasyTransact (30s) et le webhook poursuivent.
   */
  private async runQuickEasyTransactPoll(params: {
    txRef: string;
  }): Promise<void> {
    const QUICK_POLL_INTERVAL_MS = 5_000;
    const QUICK_POLL_MAX_ATTEMPTS = 6; // ~30s max
    let attempts = 0;

    return new Promise<void>((resolve) => {
      const tick = async (): Promise<void> => {
        attempts += 1;
        try {
          const status = await this.easyTransactPayinService!.reconcilePayin(
            params.txRef,
          );
          if (status !== 'pending') {
            clearInterval(timer);
            resolve();
            return;
          }
        } catch {
          // Erreur transitoire (statut indisponible) : on retente au tick suivant.
        }
        if (attempts >= QUICK_POLL_MAX_ATTEMPTS) {
          // ~30s écoulées : le cron EasyTransact prend le relais (idempotent).
          clearInterval(timer);
          resolve();
        }
      };

      const timer = setInterval(tick, QUICK_POLL_INTERVAL_MS);
      timer.unref?.();
      // Première vérification immédiate.
      void tick();
    });
  }

  /**
   * Normalise un libellé de pays fourni par le payload `/dev/*` vers son code
   * ISO2 (ex. 'Cameroon'/'CAMEROON'/'CMR' → 'CM', 'Nigeria' → 'NG', ...). Si
   * déjà ISO2, laisse tel quel ; sinon retourne `''`.
   */
  private normalizeCountryToIso2(value: unknown): string {
    const input = String(value ?? '').trim().toUpperCase();
    if (!input) return '';
    if (/^[A-Z]{2}$/.test(input)) return input; // déjà ISO2
    const map: Record<string, string> = {
      CAMEROON: 'CM',
      CMR: 'CM',
      REPUBLIQUEDUCAMEROUN: 'CM',
      SENEGAL: 'SN',
      SN: 'SN',
      BURKINAFASO: 'BF',
      BFA: 'BF',
      COTEDIVOIRE: 'CI',
      'COTE D\'IVOIRE': 'CI',
      IVORYCOAST: 'CI',
      CIV: 'CI',
      MALI: 'ML',
      MLI: 'ML',
      GHANA: 'GH',
      GHA: 'GH',
      NIGERIA: 'NG',
      NGA: 'NG',
      KENYA: 'KE',
      KEN: 'KE',
      UGANDA: 'UG',
      UGA: 'UG',
      RWANDA: 'RW',
      RWA: 'RW',
    };
    return map[input] ?? '';
  }

  /** Bornes min/max de la méthode (0 = pas de borne), identiques à l'existant. */
  private assertAmountWithinMethodLimits(method: any, amount: number): void {
    if (!Number.isFinite(amount)) return;
    const code = String(method.code).toUpperCase();
    if (method.minAmount > 0 && amount < method.minAmount) {
      throw new HttpException(
        { message: `Amount ${amount} is below minimum ${method.minAmount} for method '${code}'`, code: 'AMOUNT_BELOW_MIN' },
        HttpStatus.BAD_REQUEST,
      );
    }
    if (method.maxAmount > 0 && amount > method.maxAmount) {
      throw new HttpException(
        { message: `Amount ${amount} exceeds maximum ${method.maxAmount} for method '${code}'`, code: 'AMOUNT_EXCEEDS_MAX' },
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  /**
   * Réponse d'ÉCHEC de la charge directe, avec le lien du checkout hébergé.
   *
   * La transaction reste `payin_pending` : le lien ouvert sur la même transaction
   * peut encore être payé. `chargeStatus: 'failed'` indique que la charge directe
   * a été refusée ; `paymentLink` / `redirect_url` portent l'URL à ouvrir.
   */
  private buildDirectFallbackResponse(
    savedTransaction: any,
    fallback: any,
    extras: { currency: string; paymentMethodCode: string },
  ): any {
    return this.buildDevDirectResponse(savedTransaction, {
      currency: extras.currency,
      paymentMethodCode: extras.paymentMethodCode,
      txRef: fallback.txRef,
      paymentLink: fallback.redirect_url,
      redirect_url: fallback.redirect_url,
      chargeStatus: 'failed',
      fallback: fallback.fallback,
      directCharge: fallback.directCharge,
    });
  }

  /**
   * Réponse commune du flux développeur `/dev/direct-charge`.
   *
   * Conserve exactement la forme historique (`id`, `status`, `data`) et permet
   * d'ajouter, en cas de repli, `paymentLink`/`redirect_url` + le détail du
   * refus direct sans dupliquer la construction de la réponse.
   */
  private buildDevDirectResponse(
    savedTransaction: any,
    extras: Record<string, any> = {},
  ): any {
    const statusMap: Record<string, string> = {
      transaction_payin_pending: 'payin_pending',
      transaction_payin_success: 'payin_success',
      transaction_payin_error: 'payin_error',
      transaction_payin_closed: 'payin_closed',
    };

    return {
      id: savedTransaction._id,
      status: statusMap[savedTransaction.status] ?? savedTransaction.status,
      data: {
        estimation: savedTransaction.estimation,
        transactionRef: savedTransaction.transactionRef,
        invoiceTaxes: savedTransaction.taxesAmount,
        paymentWithTaxes: savedTransaction.paymentWithTaxes,
        transactionType: 'apiCall',
        appliedFeeRate: Number(savedTransaction.invoiceTaxes) || 0,
        ...extras,
        createdAt: savedTransaction.createdAt,
        updatedAt: savedTransaction.updatedAt,
      },
    };
  }

  async getUserBalance(userId): Promise<any> {
    const user = await this.userService.getUserById(userId);
    if (!user) return 'no user found';
    const balance = await this.balanceService.getBalanceByUserId(userId);
    return {
      balance: balance.balance,
      currency: user.countryId.currency,
      lastUpdate: balance.updatedAt
    }
  }

  async getApiTransactions(userId: string, query: any): Promise<any> {
    const res = await this.transactionService.getApiCallTransactions(userId, {
      page: query.page,
      limit: query.limit || 10,
      startDate: query.startDate,
      endDate: query.endDate,
      status: query.status,
      type: query.type,
    });
    return res;
  }

  async getApiPayouts(userId: string, query: any): Promise<any> {
    const res = await this.transactionService.getApiCallTransactions(userId, {
      page: query.page,
      limit: query.limit || 10,
      startDate: query.startDate,
      endDate: query.endDate,
      status: query.status,
      type: 'payout',
    });
    return res;
  }

  async getTransactions(userId: string, query: { page?: number; limit?: number }): Promise<any> {
    const page = Number(query?.page) > 0 ? Number(query.page) : 1;
    const limit = Number(query?.limit) > 0 ? Number(query.limit) : 20;

    const res = await this.transactionService.getAllTransactionsOfUser(userId, {
      page,
      limit,
    });

    return {
      data: res?.data || [],
      pagination: res?.pagination || {
        currentPage: page,
        limit,
        totalPages: 0,
        totalItems: 0,
        hasNextPage: false,
      },
    };
  }

  private toIdString(value: unknown): string {
    if (!value) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'object' && value !== null && '_id' in value) {
      const raw = (value as { _id: unknown })._id;
      return raw ? String(raw) : '';
    }
    return String(value);
  }

  private isUserInTransaction(transaction: any, userId: string): boolean {
    const normalizedUserId = String(userId);
    const userIdFromTx = this.toIdString(transaction?.userId);
    const senderId = this.toIdString(transaction?.senderId);
    const receiverId = this.toIdString(transaction?.receiverId);

    return (
      userIdFromTx === normalizedUserId ||
      senderId === normalizedUserId ||
      receiverId === normalizedUserId
    );
  }

  /**
   * Wrapper non-throwing de `normalizeCallbackUrl` : si la validation échoue
   * (URL invalide / mauvais protocole en prod), on retourne `undefined` et on
   * loggue un warning au lieu de propager une BadRequestException. Évite
   * qu'un mauvais webhook fasse échouer toute la transaction de payout.
   */
  private safeNormalizeCallbackUrl(callbackUrl?: string, fieldName = 'callbackUrl'): string | undefined {
    if (!callbackUrl) return undefined;
    try {
      return this.normalizeCallbackUrl(callbackUrl, fieldName);
    } catch (error: any) {
      // eslint-disable-next-line no-console
      console.warn(
        `createPayoutTransaction: ignoring invalid ${fieldName} "${callbackUrl}" — ${error?.message || error}`,
      );
      return undefined;
    }
  }

  private normalizeCallbackUrl(callbackUrl?: string, fieldName = 'callbackUrl'): string | undefined {
    if (!callbackUrl) return undefined;

    let parsed: URL;
    try {
      parsed = new URL(callbackUrl);
    } catch {
      throw new BadRequestException(`Invalid ${fieldName}`);
    }

    const isProduction = process.env.NODE_ENV === 'production';
    const protocol = parsed.protocol.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();

    if (isProduction && protocol !== 'https:') {
      throw new BadRequestException(`${fieldName} must use HTTPS in production`);
    }

    if (!isProduction && !['http:', 'https:'].includes(protocol)) {
      throw new BadRequestException(`${fieldName} must use HTTP or HTTPS`);
    }

    if (isProduction && this.isPrivateCallbackHost(hostname)) {
      throw new BadRequestException(`${fieldName} host is not allowed`);
    }

    parsed.hash = '';
    return parsed.toString();
  }

  private isPrivateCallbackHost(hostname: string): boolean {
    if (
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname === '0.0.0.0'
    ) {
      return true;
    }

    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
      const [a, b] = hostname.split('.').map(Number);
      return (
        a === 10 ||
        a === 127 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 169 && b === 254)
      );
    }

    return false;
  }
}
