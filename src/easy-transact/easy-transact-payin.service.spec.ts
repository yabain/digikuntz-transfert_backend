import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { EasyTransactPayinService } from './easy-transact-payin.service';
import { PayinProvider, PayinStatus } from 'src/payin/payin.schema';
import { TStatus } from 'src/transaction/transaction.schema';

const GATEWAY_ID = '507f1f77bcf86cd799439011';

const build = () => {
  const easyTransactService: any = {
    setCredentials: jest.fn(),
    isConfigured: jest.fn(() => true),
    hasWebhookSecret: jest.fn(() => true),
    verifyWebhookSignature: jest.fn(() => true),
    getTransactionStatus: jest.fn(),
  };
  const payinService: any = {
    getPayinByTxRef: jest.fn(),
    markPendingPayinTerminal: jest.fn(),
    hasExpiredInMinutes: jest.fn(() => false),
  };
  const transactionService: any = {
    findById: jest.fn(),
    updateTransactionStatus: jest.fn(),
  };
  const flutterwaveService: any = {
    processSuccessfulPayin: jest.fn(),
  };
  const cryptService: any = {
    decryptWithPassphrase: jest.fn(() => JSON.stringify({ apiKey: 'key' })),
  };
  const gatewayDoc = {
    _id: GATEWAY_ID,
    type: 'easy_transact',
    currency: 'XAF',
    isActive: true,
    credentials: 'encrypted',
  };
  const gatewayModel: any = {
    findById: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(gatewayDoc) })),
    findOne: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(gatewayDoc) })),
  };
  const easyTransactPayoutService: any = {
    handleWebhook: jest.fn().mockResolvedValue(null),
  };

  const service = new EasyTransactPayinService(
    easyTransactService,
    payinService,
    transactionService,
    flutterwaveService,
    cryptService,
    gatewayModel,
    easyTransactPayoutService,
  );

  return {
    service,
    easyTransactService,
    payinService,
    transactionService,
    flutterwaveService,
    cryptService,
    gatewayModel,
    gatewayDoc,
    easyTransactPayoutService,
  };
};

const pendingPayin = (overrides: Record<string, any> = {}) => ({
  txRef: 'tx-1',
  currency: 'XAF',
  provider: PayinProvider.EASY_TRANSACT,
  status: PayinStatus.PENDING,
  transactionId: 'txn-1',
  meta: { gatewayId: GATEWAY_ID, vendorReference: 'tx-1' },
  createdAt: new Date(),
  ...overrides,
});

describe('EasyTransactPayinService.loadGateway', () => {
  it('loads by id when gatewayId is a valid ObjectId', async () => {
    const m = build();
    const res = await m.service.loadGateway('XAF', GATEWAY_ID);

    expect(m.gatewayModel.findById).toHaveBeenCalledWith(GATEWAY_ID);
    expect(m.gatewayModel.findOne).not.toHaveBeenCalled();
    expect(m.cryptService.decryptWithPassphrase).toHaveBeenCalledWith('encrypted');
    expect(m.easyTransactService.setCredentials).toHaveBeenCalledWith({ apiKey: 'key' });
    expect(res.gateway).toBe(m.gatewayDoc);
  });

  it('falls back to active gateway for currency when id invalid or wrong type', async () => {
    const m = build();
    await m.service.loadGateway('xaf', 'not-an-object-id');
    expect(m.gatewayModel.findOne).toHaveBeenCalledWith({
      type: 'easy_transact',
      isActive: true,
      currency: 'XAF',
    });
  });

  it('ignores an id pointing to a gateway of another type', async () => {
    const m = build();
    const other = { ...m.gatewayDoc, type: 'orange_cm' };
    m.gatewayModel.findById.mockReturnValue({
      exec: jest.fn().mockResolvedValue(other),
    });
    await m.service.loadGateway('XAF', GATEWAY_ID);
    expect(m.gatewayModel.findOne).toHaveBeenCalled();
  });

  it('throws NotFound when no gateway found', async () => {
    const m = build();
    m.gatewayModel.findById.mockReturnValue({ exec: jest.fn().mockResolvedValue(null) });
    m.gatewayModel.findOne.mockReturnValue({ exec: jest.fn().mockResolvedValue(null) });

    await expect(m.service.loadGateway('XAF', GATEWAY_ID)).rejects.toThrow(
      /No active easy_transact gateway/,
    );
  });
});

describe('EasyTransactPayinService.reconcilePayin', () => {
  it('returns terminal status without calling upstream', async () => {
    const m = build();
    m.payinService.getPayinByTxRef.mockResolvedValue(
      pendingPayin({ status: PayinStatus.SUCCESSFUL }),
    );
    await expect(m.service.reconcilePayin('tx-1')).resolves.toBe('successful');
    expect(m.easyTransactService.getTransactionStatus).not.toHaveBeenCalled();
  });

  it('throws when payin does not exist', async () => {
    const m = build();
    m.payinService.getPayinByTxRef.mockResolvedValue(null);
    await expect(m.service.reconcilePayin('tx-1')).rejects.toThrow(/not found/i);
  });

  it('throws NOT_CONFIGURED when credentials have no API key', async () => {
    const m = build();
    m.payinService.getPayinByTxRef.mockResolvedValue(pendingPayin());
    m.easyTransactService.isConfigured.mockReturnValue(false);

    await expect(m.service.reconcilePayin('tx-1')).rejects.toMatchObject({
      status: 503,
      response: expect.objectContaining({ code: 'EASY_TRANSACT_NOT_CONFIGURED' }),
    });
  });

  it('finalizes success, marks payin successful and credits once', async () => {
    const m = build();
    const payin = pendingPayin();
    m.payinService.getPayinByTxRef.mockResolvedValue(payin);
    m.easyTransactService.getTransactionStatus.mockResolvedValue({
      status: 'SUCCESS',
      data: { status: 'SUCCESS' },
    });
    m.payinService.markPendingPayinTerminal.mockResolvedValue({
      ...payin,
      status: PayinStatus.SUCCESSFUL,
    });
    m.transactionService.findById.mockResolvedValue({ _id: 'txn-1' });

    await expect(m.service.reconcilePayin('tx-1')).resolves.toBe('successful');
    expect(m.payinService.markPendingPayinTerminal).toHaveBeenCalledWith(
      'tx-1',
      PayinStatus.SUCCESSFUL,
      { raw: { status: 'SUCCESS' } },
    );
    expect(m.transactionService.findById).toHaveBeenCalledWith('txn-1');
    expect(m.flutterwaveService.processSuccessfulPayin).toHaveBeenCalledWith(
      { _id: 'txn-1' },
      'txn-1',
    );
  });

  it('does not credit when the payin was already terminal (race)', async () => {
    const m = build();
    m.payinService.getPayinByTxRef.mockResolvedValue(pendingPayin());
    m.easyTransactService.getTransactionStatus.mockResolvedValue({
      status: 'SUCCESS',
      data: {},
    });
    m.payinService.markPendingPayinTerminal.mockResolvedValue(null);

    await expect(m.service.reconcilePayin('tx-1')).resolves.toBe('successful');
    expect(m.flutterwaveService.processSuccessfulPayin).not.toHaveBeenCalled();
  });

  it('finalizes FAILED and closes transaction in PAYINERROR', async () => {
    const m = build();
    const payin = pendingPayin();
    m.payinService.getPayinByTxRef.mockResolvedValue(payin);
    m.easyTransactService.getTransactionStatus.mockResolvedValue({
      status: 'FAILED',
      data: { status: 'FAILED' },
    });
    m.payinService.markPendingPayinTerminal.mockResolvedValue({
      ...payin,
      status: PayinStatus.FAILED,
    });

    await expect(m.service.reconcilePayin('tx-1')).resolves.toBe('failed');
    expect(m.payinService.markPendingPayinTerminal).toHaveBeenCalledWith(
      'tx-1',
      PayinStatus.FAILED,
      expect.objectContaining({
        raw: { status: 'FAILED' },
        error: expect.objectContaining({ source: 'easy_transact' }),
      }),
    );
    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      'txn-1',
      TStatus.PAYINERROR,
      { status: 'FAILED' },
    );
  });

  it('finalizes EXPIRED as CANCELLED / PAYINCLOSED', async () => {
    const m = build();
    const payin = pendingPayin();
    m.payinService.getPayinByTxRef.mockResolvedValue(payin);
    m.easyTransactService.getTransactionStatus.mockResolvedValue({
      status: 'EXPIRED',
      data: { status: 'EXPIRED' },
    });
    m.payinService.markPendingPayinTerminal.mockResolvedValue({
      ...payin,
      status: PayinStatus.CANCELLED,
    });

    await expect(m.service.reconcilePayin('tx-1')).resolves.toBe('cancelled');
    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      'txn-1',
      TStatus.PAYINCLOSED,
      { status: 'EXPIRED' },
    );
  });

  it('keeps pending when upstream is not terminal and not expired', async () => {
    const m = build();
    m.payinService.getPayinByTxRef.mockResolvedValue(pendingPayin());
    m.easyTransactService.getTransactionStatus.mockResolvedValue({
      status: 'PROCESSING',
      data: {},
    });

    await expect(m.service.reconcilePayin('tx-1')).resolves.toBe('pending');
    expect(m.payinService.markPendingPayinTerminal).not.toHaveBeenCalled();
  });

  it('cancels an expired still-pending payin', async () => {
    const m = build();
    const payin = pendingPayin();
    m.payinService.getPayinByTxRef.mockResolvedValue(payin);
    m.easyTransactService.getTransactionStatus.mockResolvedValue({
      status: 'PENDING',
      data: {},
    });
    m.payinService.hasExpiredInMinutes.mockReturnValue(true);
    m.payinService.markPendingPayinTerminal.mockResolvedValue({
      ...payin,
      status: PayinStatus.CANCELLED,
    });

    await expect(m.service.reconcilePayin('tx-1', 30)).resolves.toBe('cancelled');
    expect(m.payinService.markPendingPayinTerminal).toHaveBeenCalledWith(
      'tx-1',
      PayinStatus.CANCELLED,
      expect.objectContaining({ error: expect.objectContaining({ source: 'easy_transact' }) }),
    );
    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      'txn-1',
      TStatus.PAYINCLOSED,
      {},
    );
  });
});

describe('EasyTransactPayinService.handleWebhook', () => {
  const webhookPayload = (overrides: Record<string, any> = {}) => ({
    vendor_reference: 'tx-1',
    status: 'SUCCESS',
    ...overrides,
  });
  const input = (payload: Record<string, any>) => ({
    rawBody: JSON.stringify(payload),
    timestamp: '1234567890',
    signature: 'sig',
    payload,
  });

  it('ignores missing vendor_reference or status', async () => {
    const m = build();
    await expect(m.service.handleWebhook(input({ vendor_reference: 'tx-1' }))).resolves.toEqual({
      status: 'ok',
      ignored: 'missing_fields',
    });
    await expect(m.service.handleWebhook(input({ status: 'SUCCESS' }))).resolves.toEqual({
      status: 'ok',
      ignored: 'missing_fields',
    });
  });

  it('ignores unknown payin and non-EasyTransact payin', async () => {
    const m = build();
    m.payinService.getPayinByTxRef.mockResolvedValue(null);
    await expect(m.service.handleWebhook(input(webhookPayload()))).resolves.toEqual({
      status: 'ok',
      ignored: 'payin_not_found',
    });

    m.payinService.getPayinByTxRef.mockResolvedValue(
      pendingPayin({ provider: PayinProvider.ORANGE_CM }),
    );
    await expect(m.service.handleWebhook(input(webhookPayload()))).resolves.toEqual({
      status: 'ok',
      ignored: 'payin_not_found',
    });
  });

  it('rejects missing raw body before touching signature', async () => {
    const m = build();
    m.payinService.getPayinByTxRef.mockResolvedValue(pendingPayin());
    await expect(
      m.service.handleWebhook({
        rawBody: '',
        timestamp: '1',
        signature: 'sig',
        payload: webhookPayload(),
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(m.gatewayModel.findById).not.toHaveBeenCalled();
    expect(m.payinService.markPendingPayinTerminal).not.toHaveBeenCalled();
  });

  it('fails with 503 when no webhook secret is configured', async () => {
    const m = build();
    m.payinService.getPayinByTxRef.mockResolvedValue(pendingPayin());
    m.easyTransactService.hasWebhookSecret.mockReturnValue(false);
    await expect(m.service.handleWebhook(input(webhookPayload()))).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('rejects invalid signature without any write', async () => {
    const m = build();
    m.payinService.getPayinByTxRef.mockResolvedValue(pendingPayin());
    m.easyTransactService.verifyWebhookSignature.mockReturnValue(false);

    await expect(m.service.handleWebhook(input(webhookPayload()))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(m.payinService.markPendingPayinTerminal).not.toHaveBeenCalled();
    expect(m.flutterwaveService.processSuccessfulPayin).not.toHaveBeenCalled();
  });

  it('ignores non-terminal webhook status', async () => {
    const m = build();
    m.payinService.getPayinByTxRef.mockResolvedValue(pendingPayin());
    const payload = webhookPayload({ status: 'PROCESSING' });
    await expect(m.service.handleWebhook(input(payload))).resolves.toEqual({
      status: 'ok',
      ignored: 'status:PROCESSING',
    });
    expect(m.payinService.markPendingPayinTerminal).not.toHaveBeenCalled();
  });

  it('finalizes SUCCESS and credits the transaction', async () => {
    const m = build();
    const payin = pendingPayin();
    m.payinService.getPayinByTxRef.mockResolvedValue(payin);
    m.payinService.markPendingPayinTerminal.mockResolvedValue({
      ...payin,
      status: PayinStatus.SUCCESSFUL,
    });
    m.transactionService.findById.mockResolvedValue({ _id: 'txn-1' });

    const payload = webhookPayload();
    const res = await m.service.handleWebhook(input(payload));

    expect(m.easyTransactService.verifyWebhookSignature).toHaveBeenCalledWith(
      JSON.stringify(payload),
      '1234567890',
      'sig',
    );
    expect(m.payinService.markPendingPayinTerminal).toHaveBeenCalledWith(
      'tx-1',
      PayinStatus.SUCCESSFUL,
      { raw: payload },
    );
    expect(m.flutterwaveService.processSuccessfulPayin).toHaveBeenCalledWith(
      { _id: 'txn-1' },
      'txn-1',
    );
    expect(res.status).toBe('ok');
    expect(res.payin.status).toBe(PayinStatus.SUCCESSFUL);
  });

  it('replays SUCCESS idempotently on an already successful payin', async () => {
    const m = build();
    const payin = pendingPayin({ status: PayinStatus.SUCCESSFUL });
    m.payinService.getPayinByTxRef.mockResolvedValue(payin);
    m.transactionService.findById.mockResolvedValue({ _id: 'txn-1' });

    const res = await m.service.handleWebhook(input(webhookPayload()));
    expect(m.payinService.markPendingPayinTerminal).not.toHaveBeenCalled();
    expect(m.flutterwaveService.processSuccessfulPayin).toHaveBeenCalled();
    expect(res).toEqual({ status: 'ok', payin });
  });

  it('ignores SUCCESS arriving after a terminal failure', async () => {
    const m = build();
    m.payinService.getPayinByTxRef.mockResolvedValue(
      pendingPayin({ status: PayinStatus.FAILED }),
    );
    const res = await m.service.handleWebhook(input(webhookPayload()));
    expect(res).toEqual({ status: 'ok', ignored: 'already_failed' });
    expect(m.payinService.markPendingPayinTerminal).not.toHaveBeenCalled();
  });

  it('finalizes FAILED and closes the transaction', async () => {
    const m = build();
    const payin = pendingPayin();
    m.payinService.getPayinByTxRef.mockResolvedValue(payin);
    m.payinService.markPendingPayinTerminal.mockResolvedValue({
      ...payin,
      status: PayinStatus.FAILED,
    });
    const payload = webhookPayload({ status: 'FAILED', failure_reason: 'Insufficient funds' });

    const res = await m.service.handleWebhook(input(payload));

    expect(m.payinService.markPendingPayinTerminal).toHaveBeenCalledWith(
      'tx-1',
      PayinStatus.FAILED,
      expect.objectContaining({
        raw: payload,
        error: expect.objectContaining({
          message: 'Insufficient funds',
          upstreamStatus: 'FAILED',
        }),
      }),
    );
    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      'txn-1',
      TStatus.PAYINERROR,
      payload,
    );
    expect(res.status).toBe('ok');
  });

  it('ignores REVERSED / REFUNDED after a successful payin', async () => {
    const m = build();
    m.payinService.getPayinByTxRef.mockResolvedValue(
      pendingPayin({ status: PayinStatus.SUCCESSFUL }),
    );
    const res = await m.service.handleWebhook(
      input(webhookPayload({ status: 'REVERSED' })),
    );
    expect(res).toEqual({ status: 'ok', ignored: 'post_success_reversed' });
    expect(m.payinService.markPendingPayinTerminal).not.toHaveBeenCalled();
  });

  it('finalizes EXPIRED as CANCELLED / PAYINCLOSED', async () => {
    const m = build();
    const payin = pendingPayin();
    m.payinService.getPayinByTxRef.mockResolvedValue(payin);
    m.payinService.markPendingPayinTerminal.mockResolvedValue({
      ...payin,
      status: PayinStatus.CANCELLED,
    });
    const payload = webhookPayload({ status: 'EXPIRED' });

    const res = await m.service.handleWebhook(input(payload));
    expect(m.payinService.markPendingPayinTerminal).toHaveBeenCalledWith(
      'tx-1',
      PayinStatus.CANCELLED,
      expect.objectContaining({ raw: payload }),
    );
    expect(m.transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      'txn-1',
      TStatus.PAYINCLOSED,
      payload,
    );
    expect(res.status).toBe('ok');
  });
});
