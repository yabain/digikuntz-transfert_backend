/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { FlutterwaveService } from './flutterwave.service';

const TX_ID = '507f1f77bcf86cd799439012';
const GATEWAY_ID = '507f1f77bcf86cd799439011';

function build(overrides?: {
  transaction?: Record<string, any>;
  method?: any;
  gateway?: any;
}) {
  const transaction = {
    _id: TX_ID,
    transactionType: 'withdrawal',
    paymentMethod: 'ORANGEMONEY',
    receiverCurrency: 'XAF',
    senderCurrency: 'XAF',
    ...overrides?.transaction,
  };
  const gateway = overrides?.gateway ?? {
    _id: GATEWAY_ID,
    type: 'easy_transact',
    currency: 'XAF',
    isActive: true,
  };
  const transactionService = {
    findById: jest.fn().mockResolvedValue(transaction),
    claimTransactionForPayout: jest.fn(),
  };
  const paymentMethodService = {
    findActivePayoutByCode: jest.fn().mockResolvedValue(overrides?.method),
    findByCode: jest.fn().mockResolvedValue(overrides?.method),
  };
  const gatewayModel = {
    findById: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(gateway),
    })),
    findOne: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(gateway),
    })),
  };
  const easyTransactPayoutService = {
    initiatePayout: jest.fn().mockResolvedValue({ _id: TX_ID }),
  };
  const payoutService = { verifyPayout: jest.fn() };

  const args = new Array<unknown>(24).fill({});
  args[2] = { getConfig: jest.fn() };
  args[5] = payoutService;
  args[6] = transactionService;
  args[10] = {
    notifyTransferSuccess: jest.fn(),
    notifyWithdrawalSuccess: jest.fn(),
    notifyAdminPayoutFailed: jest.fn(),
  };
  args[14] = gatewayModel;
  args[16] = paymentMethodService;
  args[23] = easyTransactPayoutService;

  const service = new FlutterwaveService(
    ...(args as unknown as ConstructorParameters<typeof FlutterwaveService>),
  );
  return {
    service,
    transaction,
    transactionService,
    paymentMethodService,
    gatewayModel,
    easyTransactPayoutService,
    payoutService,
  };
}

describe('FlutterwaveService.payout — routage EasyTransact', () => {
  it('routes to EasyTransact when the beneficiary method is bound to it', async () => {
    const m = build({
      method: {
        gatewayId: { _id: GATEWAY_ID, type: 'easy_transact' },
      },
    });

    await m.service.payout(TX_ID, 'user-1');

    expect(m.easyTransactPayoutService.initiatePayout).toHaveBeenCalledWith(
      TX_ID,
      'user-1',
      false,
      GATEWAY_ID,
    );
    expect(
      m.transactionService.claimTransactionForPayout,
    ).not.toHaveBeenCalled();
  });

  it('uses the active payout method for the OM operator alias', async () => {
    const m = build({
      transaction: { paymentMethod: 'OM' },
      method: { gatewayId: { _id: GATEWAY_ID, type: 'easy_transact' } },
    });

    await m.service.payout(TX_ID, 'user-1');

    expect(m.paymentMethodService.findActivePayoutByCode).toHaveBeenCalledWith(
      'OM',
      'XAF',
    );
    expect(m.easyTransactPayoutService.initiatePayout).toHaveBeenCalledWith(
      TX_ID,
      'user-1',
      false,
      GATEWAY_ID,
    );
  });

  it('resolves the gateway type when only its id is populated', async () => {
    const m = build({
      method: { gatewayId: GATEWAY_ID },
    });

    await m.service.payout(TX_ID, 'user-1');

    expect(m.gatewayModel.findById).toHaveBeenCalledWith(GATEWAY_ID);
    expect(m.easyTransactPayoutService.initiatePayout).toHaveBeenCalledWith(
      TX_ID,
      'user-1',
      false,
      GATEWAY_ID,
    );
  });

  it('falls back to the transaction gateway when no method is set', async () => {
    const m = build({
      transaction: { paymentMethod: undefined, gatewayId: GATEWAY_ID },
    });

    await m.service.payout(TX_ID, 'user-1');

    expect(m.easyTransactPayoutService.initiatePayout).toHaveBeenCalledWith(
      TX_ID,
      'user-1',
      false,
      GATEWAY_ID,
    );
  });

  it('falls back to the active gateway of the currency', async () => {
    const m = build({
      transaction: { paymentMethod: undefined },
    });

    await m.service.payout(TX_ID, 'user-1');

    expect(m.gatewayModel.findOne).toHaveBeenCalledWith({
      currency: 'XAF',
      isActive: true,
    });
    expect(m.easyTransactPayoutService.initiatePayout).toHaveBeenCalledWith(
      TX_ID,
      'user-1',
      false,
      GATEWAY_ID,
    );
  });

  it('keeps bank payouts on the Flutterwave path', async () => {
    const m = build({
      transaction: { paymentMethod: 'BANK' },
      method: { gatewayId: { _id: GATEWAY_ID, type: 'easy_transact' } },
    });

    // The Flutterwave path claims the transaction; we only assert it did not
    // take the EasyTransact branch.
    m.transactionService.claimTransactionForPayout.mockResolvedValue(null);
    m.transactionService.findById
      .mockResolvedValueOnce(m.transaction)
      .mockResolvedValueOnce(m.transaction);

    await expect(m.service.payout(TX_ID, 'user-1')).rejects.toBeDefined();
    expect(m.easyTransactPayoutService.initiatePayout).not.toHaveBeenCalled();
  });

  it('keeps KES payouts on the historical M-Pesa path', async () => {
    const m = build({
      transaction: {
        paymentMethod: 'ORANGEMONEY',
        receiverCurrency: 'KES',
        senderCurrency: 'KES',
      },
      method: { gatewayId: { _id: GATEWAY_ID, type: 'easy_transact' } },
    });
    m.transactionService.claimTransactionForPayout.mockResolvedValue(null);

    await expect(m.service.payout(TX_ID, 'user-1')).rejects.toBeDefined();
    expect(m.easyTransactPayoutService.initiatePayout).not.toHaveBeenCalled();
  });
});
