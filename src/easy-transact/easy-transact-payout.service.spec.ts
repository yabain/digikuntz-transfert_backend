/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-argument */
import {
  ConflictException,
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import { EasyTransactPayoutService } from './easy-transact-payout.service';
import { PayoutProvider, PayoutStatus } from 'src/payout/payout.schema';
import { TStatus } from 'src/transaction/transaction.schema';

const GATEWAY_ID = '507f1f77bcf86cd799439011';
const TX_ID = '507f1f77bcf86cd799439012';

const gatewayDoc = {
  _id: GATEWAY_ID,
  type: 'easy_transact',
  currency: 'XAF',
  isActive: true,
  credentials: 'encrypted',
};

const baseTransaction = (overrides: Record<string, any> = {}) => ({
  _id: TX_ID,
  transactionType: 'withdrawal',
  estimation: '500',
  receiverAmount: '450',
  receiverCurrency: 'XAF',
  receiverCountryCode: '237',
  bankAccountNumber: '691224472',
  bankCode: 'ORANGEMONEY',
  paymentMethod: 'ORANGEMONEY',
  raisonForTransfer: 'Retrait test',
  txRef: 'old-ref',
  ...overrides,
});

function build(overrides?: {
  transaction?: Record<string, any>;
  localPayout?: Record<string, any>;
  initiateResult?: any;
  initiateError?: any;
  remoteStatus?: any;
}) {
  const transaction = baseTransaction(overrides?.transaction);
  const easyTransactService: any = {
    setCredentials: jest.fn(),
    isConfigured: jest.fn(() => true),
    getCountryCode: jest.fn(() => 'CM'),
    getPayoutServiceCode: jest.fn(() => 'CASH_OUT'),
    hasWebhookSecret: jest.fn(() => true),
    verifyWebhookSignature: jest.fn(() => true),
    initiateTransaction: overrides?.initiateError
      ? jest.fn().mockRejectedValue(overrides.initiateError)
      : jest.fn().mockResolvedValue(
          overrides?.initiateResult ?? {
            status: 'PENDING',
            raw: { status: 'PENDING' },
          },
        ),
    getTransactionStatus: jest.fn().mockResolvedValue(
      overrides?.remoteStatus ?? {
        status: 'PENDING',
        data: { status: 'PENDING' },
        raw: { status: 'PENDING' },
      },
    ),
  };

  const transactionService: any = {
    findById: jest.fn().mockResolvedValue(transaction),
    claimTransactionForPayout: jest.fn().mockResolvedValue(transaction),
    updateTransactionStatus: jest
      .fn()
      .mockImplementation((_id: string, status: TStatus) =>
        Promise.resolve({ ...transaction, status }),
      ),
    updateTransactionTxRef: jest.fn().mockResolvedValue(transaction),
  };

  const operationNotificationService: any = {
    notifyTransferSuccess: jest.fn().mockResolvedValue(undefined),
    notifyWithdrawalSuccess: jest.fn().mockResolvedValue(undefined),
    notifyAdminPayoutFailed: jest.fn().mockResolvedValue(undefined),
  };

  const cryptService: any = {
    decryptWithPassphrase: jest.fn(() =>
      JSON.stringify({ EASY_TRANSACT_API_KEY: 'key' }),
    ),
  };

  const gatewayModel: any = {
    findById: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(gatewayDoc),
    })),
    findOne: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(gatewayDoc),
    })),
  };

  const localPayout = overrides?.localPayout ?? {
    reference: 'txPayout-1',
    txRef: 'old-ref',
    transactionId: TX_ID,
    provider: PayoutProvider.EASY_TRANSACT,
    status: PayoutStatus.PROCESSING,
    destinationCurrency: 'XAF',
    sourceCurrency: 'XAF',
    gatewayId: GATEWAY_ID,
  };

  const payoutModel: any = {
    create: jest
      .fn()
      .mockImplementation((data: any) =>
        Promise.resolve({ ...data, _id: 'payout-1' }),
      ),
    findOne: jest.fn(() => ({
      lean: jest.fn(() => ({
        exec: jest.fn().mockResolvedValue(localPayout),
      })),
      exec: jest.fn().mockResolvedValue(localPayout),
    })),
    findOneAndUpdate: jest.fn((filter: any, update: any) => ({
      exec: jest.fn().mockResolvedValue({
        ...localPayout,
        reference: filter?.reference ?? localPayout.reference,
        ...update,
      }),
    })),
  };

  const service = new EasyTransactPayoutService(
    easyTransactService,
    transactionService,
    operationNotificationService,
    cryptService,
    gatewayModel,
    payoutModel,
  );

  return {
    service,
    transaction,
    easyTransactService,
    transactionService,
    operationNotificationService,
    gatewayModel,
    payoutModel,
    localPayout,
  };
}

describe('EasyTransactPayoutService.initiatePayout', () => {
  it('initiates CASH_OUT with beneficiary in both numbers and estimation for withdrawal', async () => {
    const m = build();

    const result = await m.service.initiatePayout(TX_ID, 'user-1');

    expect(m.easyTransactService.initiateTransaction).toHaveBeenCalledWith({
      amount: '500',
      currency_code: 'XAF',
      service_code: 'CASH_OUT',
      country_code: 'CM',
      sender_number: '237691224472',
      receiver_number: '237691224472',
      vendor_reference: expect.stringMatching(/^txPayout-/),
    });
    const payload = m.easyTransactService.initiateTransaction.mock.calls[0][0];
    expect(m.payoutModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        reference: payload.vendor_reference,
        txRef: 'old-ref',
        transactionId: TX_ID,
        provider: PayoutProvider.EASY_TRANSACT,
        status: PayoutStatus.PROCESSING,
        type: 'mobile_money',
        amount: 500,
        sourceCurrency: 'XAF',
        destinationCurrency: 'XAF',
        accountNumber: '237691224472',
        gatewayId: GATEWAY_ID,
      }),
    );
    expect(m.transactionService.updateTransactionTxRef).toHaveBeenCalledWith(
      TX_ID,
      payload.vendor_reference,
    );
    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      TX_ID,
      TStatus.PAYOUTPENDING,
      { status: 'PENDING' },
    );
    expect(result.status).toBe(TStatus.PAYOUTPENDING);
  });

  it('uses receiverAmount for transfers like the other providers', async () => {
    const m = build({
      transaction: {
        transactionType: 'transfer',
        receiverAmount: '750',
        estimation: '999',
      },
    });

    await m.service.initiatePayout(TX_ID, 'user-1');

    expect(m.easyTransactService.initiateTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ amount: '750' }),
    );
  });

  it('marks the transaction successful and notifies on immediate SUCCESS', async () => {
    const m = build({
      initiateResult: { status: 'SUCCESS', raw: { status: 'SUCCESS' } },
    });

    await m.service.initiatePayout(TX_ID, 'user-1');

    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      TX_ID,
      TStatus.PAYOUTSUCCESS,
      { status: 'SUCCESS' },
    );
    expect(
      m.operationNotificationService.notifyWithdrawalSuccess,
    ).toHaveBeenCalled();
    expect(m.payoutModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ reference: expect.any(String) }),
      expect.objectContaining({ status: PayoutStatus.SUCCESSFUL }),
      { new: true },
    );
  });

  it('marks the transaction failed on an explicit FAILED response', async () => {
    const m = build({
      initiateResult: { status: 'FAILED', raw: { status: 'FAILED' } },
    });

    await m.service.initiatePayout(TX_ID, 'user-1');

    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      TX_ID,
      TStatus.PAYOUTERROR,
      { status: 'FAILED' },
    );
    expect(
      m.operationNotificationService.notifyAdminPayoutFailed,
    ).toHaveBeenCalled();
    expect(m.payoutModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: PayoutStatus.FAILED }),
      { new: true },
    );
  });

  it('keeps an ambiguous initiation pending instead of refunding', async () => {
    const ambiguous = new HttpException(
      { code: 'EASY_TRANSACT_AMBIGUOUS', message: 'timeout' },
      HttpStatus.BAD_GATEWAY,
    );
    const m = build({ initiateError: ambiguous });

    const result = await m.service.initiatePayout(TX_ID, 'user-1');

    expect(result.status).toBe(TStatus.PAYOUTPENDING);
    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      TX_ID,
      TStatus.PAYOUTPENDING,
      expect.objectContaining({ code: 'EASY_TRANSACT_AMBIGUOUS' }),
    );
    expect(
      m.transactionService.updateTransactionStatus,
    ).not.toHaveBeenCalledWith(TX_ID, TStatus.PAYOUTERROR, expect.anything());
    expect(m.payoutModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      { raw: expect.objectContaining({ code: 'EASY_TRANSACT_AMBIGUOUS' }) },
      { new: true },
    );
  });

  it('refunds and throws on an explicit pre-charge/auth failure', async () => {
    const authError = new HttpException(
      { code: 'EASY_TRANSACT_AUTH_FAILED', message: 'IP not whitelisted' },
      HttpStatus.BAD_GATEWAY,
    );
    const m = build({ initiateError: authError });

    await expect(m.service.initiatePayout(TX_ID, 'user-1')).rejects.toBe(
      authError,
    );

    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      TX_ID,
      TStatus.PAYOUTERROR,
      expect.objectContaining({ code: 'EASY_TRANSACT_AUTH_FAILED' }),
    );
    expect(m.payoutModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: PayoutStatus.FAILED }),
      { new: true },
    );
  });

  it('fails setup and refunds when the beneficiary number is missing', async () => {
    const m = build({
      transaction: { bankAccountNumber: '', receiverMobileAccountNumber: '' },
    });

    await expect(
      m.service.initiatePayout(TX_ID, 'user-1'),
    ).rejects.toBeInstanceOf(HttpException);

    expect(m.payoutModel.create).not.toHaveBeenCalled();
    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      TX_ID,
      TStatus.PAYOUTERROR,
      expect.anything(),
    );
  });

  it('rejects retry for API payouts', async () => {
    const m = build({ transaction: { isApiPayout: true } });

    await expect(
      m.service.initiatePayout(TX_ID, 'user-1', true),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(
      m.transactionService.claimTransactionForPayout,
    ).not.toHaveBeenCalled();
  });
});

describe('EasyTransactPayoutService.verifyPayout', () => {
  it('returns a terminal payout without calling upstream', async () => {
    const m = build({
      localPayout: {
        reference: 'txPayout-1',
        provider: PayoutProvider.EASY_TRANSACT,
        status: PayoutStatus.SUCCESSFUL,
        transactionId: TX_ID,
        destinationCurrency: 'XAF',
        gatewayId: GATEWAY_ID,
      },
    });

    const result = await m.service.verifyPayout('txPayout-1');

    expect(m.easyTransactService.getTransactionStatus).not.toHaveBeenCalled();
    expect(result.status).toBe(PayoutStatus.SUCCESSFUL);
  });

  it('reconciles a PAYOUTCLOSED transaction when payout is already SUCCESSFUL', async () => {
    const m = build({
      transaction: { status: TStatus.PAYOUTCLOSED },
      localPayout: {
        reference: 'txPayout-1',
        provider: PayoutProvider.EASY_TRANSACT,
        status: PayoutStatus.SUCCESSFUL,
        transactionId: TX_ID,
        raw: { status: 'SUCCESS' },
        destinationCurrency: 'XAF',
        gatewayId: GATEWAY_ID,
      },
    });

    await m.service.verifyPayout('txPayout-1');

    expect(m.easyTransactService.getTransactionStatus).not.toHaveBeenCalled();
    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      TX_ID,
      TStatus.PAYOUTSUCCESS,
      { status: 'SUCCESS' },
    );
    expect(
      m.operationNotificationService.notifyWithdrawalSuccess,
    ).toHaveBeenCalled();
  });

  it('does not replay the transition when transaction is already PAYOUTSUCCESS', async () => {
    const m = build({
      transaction: { status: TStatus.PAYOUTSUCCESS },
      localPayout: {
        reference: 'txPayout-1',
        provider: PayoutProvider.EASY_TRANSACT,
        status: PayoutStatus.SUCCESSFUL,
        transactionId: TX_ID,
        destinationCurrency: 'XAF',
        gatewayId: GATEWAY_ID,
      },
    });

    await m.service.verifyPayout('txPayout-1');

    expect(m.transactionService.updateTransactionStatus).not.toHaveBeenCalled();
    expect(
      m.operationNotificationService.notifyWithdrawalSuccess,
    ).not.toHaveBeenCalled();
  });

  it('finalizes a successful payout and notifies', async () => {
    const m = build({
      remoteStatus: { status: 'SUCCESS', raw: { status: 'SUCCESS' } },
    });

    const result = await m.service.verifyPayout('txPayout-1');

    expect(m.easyTransactService.getTransactionStatus).toHaveBeenCalledWith(
      'txPayout-1',
    );
    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      TX_ID,
      TStatus.PAYOUTSUCCESS,
      { status: 'SUCCESS' },
    );
    expect(
      m.operationNotificationService.notifyWithdrawalSuccess,
    ).toHaveBeenCalled();
    expect(m.payoutModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ reference: 'txPayout-1' }),
      expect.objectContaining({ status: PayoutStatus.SUCCESSFUL }),
      { new: true },
    );
    expect(result.status).toBe(PayoutStatus.SUCCESSFUL);
  });

  it('fails a failed payout and refunds the transaction', async () => {
    const m = build({
      remoteStatus: { status: 'FAILED', raw: { status: 'FAILED' } },
    });

    await m.service.verifyPayout('txPayout-1');

    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      TX_ID,
      TStatus.PAYOUTERROR,
      { status: 'FAILED' },
    );
    expect(
      m.operationNotificationService.notifyAdminPayoutFailed,
    ).toHaveBeenCalled();
    expect(m.payoutModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: PayoutStatus.FAILED }),
      { new: true },
    );
  });

  it('keeps a pending payout pending', async () => {
    const m = build();

    const result = await m.service.verifyPayout('txPayout-1');

    expect(m.transactionService.updateTransactionStatus).not.toHaveBeenCalled();
    expect(result.status).toBe(PayoutStatus.PROCESSING);
    expect(result.upstreamStatus).toBe('PENDING');
  });
});

describe('EasyTransactPayoutService.handleWebhook', () => {
  const input = (payload: Record<string, any>) => ({
    rawBody: JSON.stringify(payload),
    timestamp: '1234567890',
    signature: 'sig',
    payload,
  });

  it('returns null when the reference is not a payout', async () => {
    const m = build();
    m.payoutModel.findOne.mockReturnValue({
      lean: jest.fn(() => ({
        exec: jest.fn().mockResolvedValue(null),
      })),
    });

    await expect(
      m.service.handleWebhook(
        input({ vendor_reference: 'unknown', status: 'SUCCESS' }),
      ),
    ).resolves.toBeNull();
  });

  it('rejects an invalid signature without writing', async () => {
    const m = build();
    m.easyTransactService.verifyWebhookSignature.mockReturnValue(false);

    await expect(
      m.service.handleWebhook(
        input({ vendor_reference: 'txPayout-1', status: 'SUCCESS' }),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(m.transactionService.updateTransactionStatus).not.toHaveBeenCalled();
    expect(m.payoutModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('finalizes a successful payout webhook', async () => {
    const m = build();
    const payload = { vendor_reference: 'txPayout-1', status: 'SUCCESS' };

    const result = await m.service.handleWebhook(input(payload));

    expect(m.easyTransactService.verifyWebhookSignature).toHaveBeenCalledWith(
      JSON.stringify(payload),
      '1234567890',
      'sig',
    );
    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      TX_ID,
      TStatus.PAYOUTSUCCESS,
      payload,
    );
    expect(result?.status).toBe('ok');
    expect(result?.payout?.status).toBe(PayoutStatus.SUCCESSFUL);
  });
});
