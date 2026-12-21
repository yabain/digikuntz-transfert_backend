import { FlutterwaveService } from './flutterwave.service';

type ServiceArgs = ConstructorParameters<typeof FlutterwaveService>;

const API = 1;
const PAYIN = 4;
const TRANSACTION = 6;
const GATEWAY_MODEL = 14;
const CRYPT = 15;
const CONFIG = 17;
const AUDIT = 20;

function buildService(overrides?: {
  payinCurrency?: string;
  payinProvider?: string;
}) {
  const payin = {
    getPayinByTxRef: jest.fn().mockResolvedValue({
      provider: overrides?.payinProvider ?? 'flutterwave',
      currency: overrides?.payinCurrency ?? 'XAF',
    }),
    setCredentials: jest.fn(),
    verifyWebhook: jest.fn().mockResolvedValue({
      status: 'ok',
      payin: null,
    }),
    verifyPayin: jest.fn().mockResolvedValue({
      transactionId: 'tx-1',
      status: 'pending',
      txRef: 'txDirect-1',
    }),
  };
  const transaction = {
    findById: jest.fn().mockResolvedValue({
      _id: 'tx-1',
      status: 'transaction_payin_pending',
    }),
  };
  const gateway = {
    _id: 'gw-fw-xaf',
    type: 'flutterwave',
    currency: 'XAF',
    isActive: true,
    credentials: 'encrypted',
  };
  const gatewayModel = {
    findOne: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(gateway),
    })),
    find: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue([gateway]),
    })),
    findById: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(gateway),
    })),
  };
  const crypt = {
    decryptWithPassphrase: jest.fn(() =>
      JSON.stringify({
        secretKey: 'sk_test',
        secretHash: 'configured-hash',
      }),
    ),
  };
  const config = { get: jest.fn() };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const mpesa = { setCredentials: jest.fn() };

  const args = new Array<unknown>(23).fill({});
  args[API] = {};
  args[PAYIN] = payin;
  args[TRANSACTION] = transaction;
  args[GATEWAY_MODEL] = gatewayModel;
  args[CRYPT] = crypt;
  args[CONFIG] = config;
  args[19] = mpesa;
  args[AUDIT] = audit;

  return {
    service: new FlutterwaveService(...(args as unknown as ServiceArgs)),
    payin,
    transaction,
    gatewayModel,
    crypt,
  };
}

describe('FlutterwaveService — credential loading before verification', () => {
  it('loads Flutterwave credentials for the webhook currency before verifyWebhook', async () => {
    const { service, payin } = buildService();
    const order: string[] = [];
    payin.setCredentials.mockImplementation(() => order.push('setCredentials'));
    payin.verifyWebhook.mockImplementation(async () => {
      order.push('verifyWebhook');
      return { status: 'ok', payin: null };
    });

    await service.verifyWebhookPayin({
      body: {
        event: 'charge.completed',
        data: {
          tx_ref: 'txDirect-1',
          status: 'successful',
          currency: 'XAF',
        },
      },
      headers: { 'verif-hash': 'configured-hash' },
    });

    expect(payin.setCredentials).toHaveBeenCalledWith(
      expect.objectContaining({ secretKey: 'sk_test' }),
    );
    expect(payin.verifyWebhook).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining(['configured-hash']),
    );
    expect(order.indexOf('setCredentials')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('setCredentials')).toBeLessThan(
      order.indexOf('verifyWebhook'),
    );
  });

  it('loads Flutterwave credentials before cron verifyPayin', async () => {
    const { service, payin } = buildService();
    const order: string[] = [];
    payin.setCredentials.mockImplementation(() => order.push('setCredentials'));
    payin.verifyPayin.mockImplementation(async () => {
      order.push('verifyPayin');
      return { transactionId: 'tx-1', status: 'pending', txRef: 'txDirect-1' };
    });

    await service.verifyPayin('txDirect-1', '2133735993');

    expect(payin.setCredentials).toHaveBeenCalled();
    expect(order.indexOf('setCredentials')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('setCredentials')).toBeLessThan(
      order.indexOf('verifyPayin'),
    );
  });

  it('collects webhook hashes from every Flutterwave gateway, not only one per currency', async () => {
    const { service, payin, gatewayModel } = buildService();

    await service.verifyWebhookPayin({
      body: {
        event: 'charge.completed',
        data: { tx_ref: 'txDirect-1', status: 'successful', currency: 'XAF' },
      },
      headers: { 'verif-hash': 'configured-hash' },
    });

    expect(gatewayModel.find).toHaveBeenCalledWith({ type: 'flutterwave' });
    expect(payin.verifyWebhook).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining(['configured-hash']),
    );
  });

  it('does not load Flutterwave credentials for a non-Flutterwave payin', async () => {
    const { service, payin } = buildService({
      payinProvider: 'easy_transact',
      payinCurrency: 'XAF',
    });

    await service.verifyPayin('txDirect-1');

    expect(payin.setCredentials).not.toHaveBeenCalled();
  });
});
