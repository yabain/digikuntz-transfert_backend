import { HttpException, HttpStatus } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { PaymentGateway } from '../interfaces/payment-gateway.interface';
import {
  EasyTransactService,
  mapEasyTransactStatusToLocal,
  normalizeEasyTransactMsisdn,
} from 'src/easy-transact/easy-transact.service';

/**
 * Adaptateur EasyTransact du contrat `PaymentGateway`.
 *
 * Périmètre : encaissement mobile money (`createPayin`), consultation de statut.
 * Le crédit du solde et la clôture de transaction passent par
 * `EasyTransactPayinService` (webhook, cron, polling DEV), comme pour Orange CM
 * et MTN CM. Décaissement, solde et liste de transactions → 501 tant que le
 * workflow dédié n'est pas branché.
 */
export class EasyTransactProvider implements PaymentGateway {
  constructor(private readonly service: EasyTransactService) {}

  setCredentials(credentials: Record<string, any>): void {
    this.service.setCredentials(credentials);
  }

  async createPayin(transactionData: any, userId: string): Promise<any> {
    const amount = Number(transactionData.estimation || transactionData.amount || 0);
    const currency = String(
      transactionData.currency || transactionData.senderCurrency || 'XAF',
    ).toUpperCase();
    const phone = String(
      transactionData.senderContact ||
        transactionData.phone ||
        transactionData.meta?.msisdn ||
        '',
    ).trim();
    if (!phone || !Number.isFinite(amount) || amount <= 0) {
      throw new HttpException(
        {
          message:
            'EasyTransact createPayin requires a positive amount and senderContact',
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    const countryCode = String(
      transactionData.countryCode ||
        transactionData.meta?.countryCode ||
        this.service.getCountryCode(),
    )
      .trim()
      .toUpperCase();
    const senderNumber = normalizeEasyTransactMsisdn(phone, countryCode);
    const txRef =
      transactionData.txRef ||
      transactionData.transactionRef ||
      `txEt-${Date.now()}-${randomBytes(4).toString('hex')}`;

    const result = await this.service.initiateTransaction({
      // Format attendu par l'API partenaire : montant en chaîne et
      // `receiver_number` renseigné (cf. appel de référence `"amount": "500"`).
      amount: String(amount),
      currency_code: currency,
      service_code: this.service.getPayinServiceCode(),
      country_code: countryCode,
      sender_number: senderNumber,
      receiver_number: senderNumber,
      vendor_reference: String(txRef),
      ...(transactionData.networkCode
        ? { network_code: String(transactionData.networkCode) }
        : {}),
    });

    const mapped = mapEasyTransactStatusToLocal(result.status);
    return {
      status:
        mapped === 'successful'
          ? 'successful'
          : mapped === 'pending'
            ? 'pending'
            : 'failed',
      vendorReference: String(txRef),
      provider: 'easy_transact',
      raw: result.raw,
    };
  }

  async verifyPayin(txRef: string, flwTxId?: string): Promise<any> {
    const remote = await this.service.getTransactionStatus(flwTxId || txRef);
    return {
      status: mapEasyTransactStatusToLocal(remote.status),
      upstreamStatus: remote.status,
      raw: remote.raw,
    };
  }

  processSuccessfulPayin(transaction: any, transactionId: string): Promise<any> {
    throw new HttpException(
      { message: 'processSuccessfulPayin not implemented for EasyTransact' },
      HttpStatus.NOT_IMPLEMENTED,
    );
  }

  withdrawal(transactionData: any, userId: string): Promise<any> {
    throw new HttpException(
      { message: 'Withdrawal not implemented for EasyTransact' },
      HttpStatus.NOT_IMPLEMENTED,
    );
  }

  payout(transactionId: string, userId: string, retrying?: boolean): Promise<any> {
    throw new HttpException(
      { message: 'payout not implemented for EasyTransact' },
      HttpStatus.NOT_IMPLEMENTED,
    );
  }

  async verifyPayout(reference: string): Promise<any> {
    const remote = await this.service.getTransactionStatus(reference);
    return {
      status: mapEasyTransactStatusToLocal(remote.status),
      upstreamStatus: remote.status,
      raw: remote.raw,
    };
  }

  getBanksList(country: string): Promise<any> {
    throw new HttpException(
      { message: 'getBanksList not implemented for EasyTransact' },
      HttpStatus.NOT_IMPLEMENTED,
    );
  }

  createTransferFromBalance(transactionData: any, userId: string): Promise<any> {
    throw new HttpException(
      { message: 'createTransferFromBalance not implemented for EasyTransact' },
      HttpStatus.NOT_IMPLEMENTED,
    );
  }

  checkPayinStatus(transactionId: string, flwTxId?: string): Promise<any> {
    return this.verifyPayin(transactionId, flwTxId);
  }

  async checkPayoutStatus(reference: string, flwTxId?: string): Promise<any> {
    const remote = await this.service.getTransactionStatus(flwTxId || reference);
    return {
      status: mapEasyTransactStatusToLocal(remote.status),
      upstreamStatus: remote.status,
      raw: remote.raw,
    };
  }

  getBalance(currency: string, countryWallet: string): Promise<any> {
    throw new HttpException(
      { message: 'getBalance not implemented for EasyTransact' },
      HttpStatus.NOT_IMPLEMENTED,
    );
  }

  listPayinTransactions(countryWallet: string, query?: any): Promise<any> {
    throw new HttpException(
      { message: 'listPayinTransactions not implemented for EasyTransact' },
      HttpStatus.NOT_IMPLEMENTED,
    );
  }
}
