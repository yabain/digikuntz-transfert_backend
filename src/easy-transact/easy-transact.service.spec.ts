import { HttpStatus } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  EasyTransactService,
  computeEasyTransactSignature,
  verifyEasyTransactSignature,
  mapEasyTransactStatusToLocal,
  normalizeEasyTransactMsisdn,
  EASY_TRANSACT_DEFAULT_BASE_URL,
} from './easy-transact.service';

const buildService = () => {
  const http = { request: jest.fn(), get: jest.fn() };
  return { http, service: new EasyTransactService(http as any) };
};

const baseCredentials = {
  apiKey: 'test-key',
  apiSecret: 'test-secret',
  webhookSecret: 'test-webhook-secret',
};

describe('EasyTransact signature helpers', () => {
  it('computes a 64-char lowercase hex HMAC over payload+timestamp', () => {
    const sig = computeEasyTransactSignature('{"a":1}', '1234567890', 'secret');
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
  });

  it('verifies a valid signature', () => {
    const sig = computeEasyTransactSignature('test', '123', 'secret');
    expect(verifyEasyTransactSignature('test', '123', sig, 'secret')).toBe(true);
  });

  it('accepts sha256= prefix and uppercase', () => {
    const sig = computeEasyTransactSignature('test', '123', 'secret');
    expect(
      verifyEasyTransactSignature('test', '123', `sha256=${sig.toUpperCase()}`, 'secret'),
    ).toBe(true);
  });

  it('rejects an invalid signature', () => {
    expect(verifyEasyTransactSignature('test', '123', 'a'.repeat(64), 'secret')).toBe(false);
  });

  it('rejects missing secret/timestamp/signature', () => {
    const sig = computeEasyTransactSignature('test', '123', 'secret');
    expect(verifyEasyTransactSignature('test', '123', sig, undefined)).toBe(false);
    expect(verifyEasyTransactSignature('test', undefined, sig, 'secret')).toBe(false);
    expect(verifyEasyTransactSignature('test', '123', undefined, 'secret')).toBe(false);
  });

  it('rejects a non 64-hex signature', () => {
    expect(verifyEasyTransactSignature('test', '123', 'short', 'secret')).toBe(false);
  });
});

describe('EasyTransact status & phone helpers', () => {
  it.each([
    ['SUCCESS', 'successful'],
    ['FAILED', 'failed'],
    ['TIMEOUT', 'failed'],
    ['REVERSED', 'failed'],
    ['REFUNDED', 'failed'],
    ['EXPIRED', 'cancelled'],
    ['INITIATED', 'pending'],
    ['PENDING', 'pending'],
    ['PROCESSING', 'pending'],
    ['UNKNOWN', 'pending'],
    ['', 'pending'],
  ])('maps %s to %s', (upstream, local) => {
    expect(mapEasyTransactStatusToLocal(upstream)).toBe(local);
  });

  it('normalizes a national number with the country dial code', () => {
    expect(normalizeEasyTransactMsisdn('691224472', 'CM')).toBe('237691224472');
  });

  it('strips separators and leading + / 00', () => {
    expect(normalizeEasyTransactMsisdn('+237 691 224 472', 'CM')).toBe('237691224472');
    expect(normalizeEasyTransactMsisdn('00237691224472', 'CM')).toBe('237691224472');
  });

  it('returns digits unchanged when already prefixed or no dial code known', () => {
    expect(normalizeEasyTransactMsisdn('237691224472', 'CM')).toBe('237691224472');
    expect(normalizeEasyTransactMsisdn('691224472', 'ZZ')).toBe('691224472');
    expect(normalizeEasyTransactMsisdn('', 'CM')).toBe('');
  });
});

describe('EasyTransactService.getWalletBalance', () => {
  it('unwraps AxiosResponse .data and normalizes currency keys', async () => {
    const { service, http } = buildService();
    service.setCredentials({ apiKey: 'key' });
    http.get.mockReturnValue(
      of({
        data: {
          XAF: { total: '527.0000', balance: '527.0000' },
          NGN: { total: '1000', balance: '800' },
        },
      }),
    );

    const res = await service.getWalletBalance();

    expect(http.get).toHaveBeenCalledTimes(1);
    expect(res).toEqual({
      XAF: { total: '527.0000', balance: '527.0000' },
      NGN: { total: '1000', balance: '800' },
    });
  });

  it('falls back to response object when data is missing', async () => {
    const { service, http } = buildService();
    service.setCredentials({ apiKey: 'key' });
    http.get.mockReturnValue(of({ XAF: { total: '0', balance: '0' } }));

    const res = await service.getWalletBalance();

    expect(res).toEqual({ XAF: { total: '0', balance: '0' } });
  });

  it('returns empty map when payload is empty', async () => {
    const { service, http } = buildService();
    service.setCredentials({ apiKey: 'key' });
    http.get.mockReturnValue(of({ data: {} }));

    const res = await service.getWalletBalance();

    expect(res).toEqual({});
  });

  it('throws NOT_CONFIGURED when API key missing', async () => {
    const { service } = buildService();
    await expect(service.getWalletBalance()).rejects.toMatchObject({
      status: 503,
    });
  });
});

describe('EasyTransactService credentials', () => {
  it('reads credentials and normalizes URLs and codes', () => {
    const { service } = buildService();
    service.setCredentials({
      EASY_TRANSACT_API_KEY: 'key',
      EASY_TRANSACT_API_SECRET: 'secret',
      EASY_TRANSACT_WEBHOOK_SECRET: 'wh',
      EASY_TRANSACT_BASE_URL: 'https://api.example.com///',
      EASY_TRANSACT_CHECKOUT_BASE_URL: 'https://checkout.example.com/',
      EASY_TRANSACT_COUNTRY_CODE: 'cm',
      EASY_TRANSACT_SERVICE_CODE_PAYIN: 'cash_in',
      EASY_TRANSACT_SERVICE_CODE_PAYOUT: 'cash_out',
    });

    expect(service.isConfigured()).toBe(true);
    expect(service.hasSigningSecret()).toBe(true);
    expect(service.hasWebhookSecret()).toBe(true);
    expect(service.getCheckoutBaseUrl()).toBe('https://checkout.example.com');
    expect(service.getCountryCode()).toBe('CM');
    expect(service.getPayinServiceCode()).toBe('CASH_IN');
    expect(service.getPayoutServiceCode()).toBe('CASH_OUT');
  });

  it('uses defaults and falls back invalid country code to CM', () => {
    const { service } = buildService();
    service.setCredentials({ apiKey: 'key', countryCode: 'INVALID' });
    expect(service.getCountryCode()).toBe('CM');
    expect(service.getPayinServiceCode()).toBe('CASH_IN');
    expect(service.getPayoutServiceCode()).toBe('CASH_OUT');
    expect(service.getCheckoutBaseUrl()).toBe('');
  });

  it('resets previous credentials on each call', () => {
    const { service } = buildService();
    service.setCredentials({ apiKey: 'key', apiSecret: 'secret' });
    service.setCredentials({});
    expect(service.isConfigured()).toBe(false);
    expect(service.hasSigningSecret()).toBe(false);
    expect(service.hasWebhookSecret()).toBe(false);
  });

  it('hasWebhookSecret falls back to apiSecret', () => {
    const { service } = buildService();
    service.setCredentials({ apiKey: 'key', apiSecret: 'secret' });
    expect(service.hasWebhookSecret()).toBe(true);
  });

  it('buildCheckoutUrl returns empty without checkout base or id', () => {
    const { service } = buildService();
    service.setCredentials({ apiKey: 'key' });
    expect(service.buildCheckoutUrl('abc')).toBe('');
    service.setCredentials({ apiKey: 'key', checkoutBaseUrl: 'https://pay.example.com' });
    expect(service.buildCheckoutUrl('abc')).toBe('https://pay.example.com/abc');
    expect(service.buildCheckoutUrl('')).toBe('');
  });

  it('throws NOT_CONFIGURED when API key missing', async () => {
    const { service } = buildService();
    await expect(
      service.initiateTransaction({
        amount: '100',
        currency_code: 'XAF',
        service_code: 'CASH_IN',
        country_code: 'CM',
        vendor_reference: 'tx-1',
      }),
    ).rejects.toMatchObject({ status: HttpStatus.SERVICE_UNAVAILABLE });
  });
});

describe('EasyTransactService request', () => {
  let service: EasyTransactService;
  let http: { request: jest.Mock };

  beforeEach(() => {
    const built = buildService();
    service = built.service;
    http = built.http;
    service.setCredentials(baseCredentials);
  });

  it('sends signed headers and serialized body', async () => {
    http.request.mockReturnValue(of({ data: { status: 'SUCCESS' } }));

    await service.initiateTransaction({
      amount: '100',
      currency_code: 'XAF',
      service_code: 'CASH_IN',
      country_code: 'CM',
      vendor_reference: 'tx-1',
    });

    const call = http.request.mock.calls[0][0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe(`${EASY_TRANSACT_DEFAULT_BASE_URL}/api/v1/partner/transactions/initiate`);
    expect(call.headers['X-API-KEY']).toBe('test-key');
    expect(call.headers['X-Signature']).toMatch(/^[0-9a-f]{64}$/);
    expect(call.headers['X-Timestamp']).toBeDefined();
    expect(JSON.parse(call.data)).toMatchObject({ vendor_reference: 'tx-1' });
  });

  it('omits signature headers when no API secret is configured', async () => {
    service.setCredentials({ apiKey: 'key-only' });
    http.request.mockReturnValue(of({ data: { status: 'PENDING' } }));

    await service.getTransactionStatus('tx-1');

    const call = http.request.mock.calls[0][0];
    expect(call.headers['X-API-KEY']).toBe('key-only');
    expect(call.headers['X-Signature']).toBeUndefined();
    expect(call.headers['X-Timestamp']).toBeUndefined();
    expect(call.data).toBeUndefined();
  });

  it('maps 400 rejection to EASY_TRANSACT_PRE_CHARGE_FAILED', async () => {
    http.request.mockReturnValue(
      throwError(() => ({
        response: { status: 400, data: { code: 'INVALID_PHONE', detail: 'Invalid phone' } },
      })),
    );

    await expect(
      service.initiateTransaction({
        amount: '100',
        currency_code: 'XAF',
        service_code: 'CASH_IN',
        country_code: 'CM',
        vendor_reference: 'tx-1',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      response: expect.objectContaining({ code: 'EASY_TRANSACT_PRE_CHARGE_FAILED' }),
    });
  });

  it('maps 401/403 to EASY_TRANSACT_AUTH_FAILED', async () => {
    http.request.mockReturnValue(
      throwError(() => ({
        response: { status: 401, data: { code: '401', detail: 'Bad key' } },
      })),
    );

    await expect(
      service.initiateTransaction({
        amount: '100',
        currency_code: 'XAF',
        service_code: 'CASH_IN',
        country_code: 'CM',
        vendor_reference: 'tx-1',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_GATEWAY,
      response: expect.objectContaining({ code: 'EASY_TRANSACT_AUTH_FAILED' }),
    });
  });

  it('traite une erreur de liste blanche IP (même en 400) comme AUTH_FAILED, sans repli', async () => {
    http.request.mockReturnValue(
      throwError(() => ({
        response: {
          status: 400,
          data: {
            code: 'UNKNOWN_ERROR',
            detail: 'Your IP address is not whitelisted for this partner account.',
          },
        },
      })),
    );

    await expect(
      service.initiateTransaction({
        amount: '100',
        currency_code: 'XAF',
        service_code: 'CASH_IN',
        country_code: 'CM',
        vendor_reference: 'tx-1',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_GATEWAY,
      response: expect.objectContaining({
        code: 'EASY_TRANSACT_AUTH_FAILED',
        message: 'Your IP address is not whitelisted for this partner account.',
      }),
    });
  });

  it('extrait le message d’une validation 422 (detail en tableau) dans le rejet pré-charge', async () => {
    http.request.mockReturnValue(
      throwError(() => ({
        response: {
          status: 422,
          data: {
            detail: [{ msg: 'amount must be a string' }],
          },
        },
      })),
    );

    await expect(
      service.initiateTransaction({
        amount: '100',
        currency_code: 'XAF',
        service_code: 'CASH_IN',
        country_code: 'CM',
        vendor_reference: 'tx-1',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      response: expect.objectContaining({
        code: 'EASY_TRANSACT_PRE_CHARGE_FAILED',
        message: 'amount must be a string',
        details: expect.objectContaining({ status: 422 }),
      }),
    });
  });

  it.each([
    ['500 response', { response: { status: 500, data: { code: '500' } } }],
    ['408 response', { response: { status: 408, data: {} } }],
    ['network error', { code: 'ECONNREFUSED', message: 'network down' }],
  ])('maps %s to EASY_TRANSACT_AMBIGUOUS', async (_label, error) => {
    http.request.mockReturnValue(throwError(() => error));

    await expect(service.getTransactionStatus('tx-1')).rejects.toMatchObject({
      status: HttpStatus.BAD_GATEWAY,
      response: expect.objectContaining({ code: 'EASY_TRANSACT_AMBIGUOUS' }),
    });
  });

  it('initiateTransaction parses snake_case vendor_reference', async () => {
    http.request.mockReturnValue(
      of({
        data: {
          status: 'INITIATED',
          vendor_reference: 'tx-123',
          is_fees_inclusive: true,
        },
      }),
    );

    const res = await service.initiateTransaction({
      amount: '100',
      currency_code: 'XAF',
      service_code: 'CASH_IN',
      country_code: 'CM',
      vendor_reference: 'tx-123',
    });
    expect(res.status).toBe('INITIATED');
    expect(res.vendorReference).toBe('tx-123');
    expect(res.isFeesInclusive).toBe(true);
  });

  it('initiateTransaction unwraps nested data envelope', async () => {
    http.request.mockReturnValue(
      of({ data: { data: { status: 'SUCCESS', vendor_reference: 'tx-9' } } }),
    );
    const res = await service.initiateTransaction({
      amount: '100',
      currency_code: 'XAF',
      service_code: 'CASH_IN',
      country_code: 'CM',
      vendor_reference: 'tx-9',
    });
    expect(res.status).toBe('SUCCESS');
    expect(res.vendorReference).toBe('tx-9');
  });

  it('getTransactionStatus queries status endpoint and parses response', async () => {
    http.request.mockReturnValue(
      of({ data: { status: 'SUCCESS', data: { status: 'SUCCESS' } } }),
    );

    const res = await service.getTransactionStatus('tx/1');
    const call = http.request.mock.calls[0][0];
    expect(call.method).toBe('GET');
    expect(call.url).toContain('/api/v1/partner/transactions/status?vendor_reference=');
    expect(call.url).toContain(encodeURIComponent('tx/1'));
    expect(res.status).toBe('SUCCESS');
  });

  it('getTransactionStatus throws MISSING_REFERENCE on empty reference', async () => {
    await expect(service.getTransactionStatus('')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'EASY_TRANSACT_MISSING_REFERENCE' }),
    });
  });

  it('refreshTransactionStatus posts vendor_reference', async () => {
    http.request.mockReturnValue(of({ data: { status: 'PENDING' } }));

    await service.refreshTransactionStatus('tx-1');

    const call = http.request.mock.calls[0][0];
    expect(call.method).toBe('POST');
    expect(call.url).toContain('/api/v1/partner/transactions/status-refresh');
    expect(JSON.parse(call.data)).toEqual({ vendor_reference: 'tx-1' });
  });

  it('createCheckoutLink parses returned id', async () => {
    http.request.mockReturnValue(of({ data: { status: 'SUCCESS', id: 'chk-1' } }));

    const res = await service.createCheckoutLink({
      amount: '100',
      currency_code: 'XAF',
      service_code: 'CASH_IN',
      country_code: 'CM',
      vendor_reference: 'tx-1',
    } as any);

    expect(res.id).toBe('chk-1');
    expect(res.status).toBe('SUCCESS');
  });
});

describe('EasyTransactService.verifyWebhookSignature', () => {
  it('verifies with webhook secret', () => {
    const { service } = buildService();
    service.setCredentials({ apiKey: 'k', webhookSecret: 'wh-secret' });
    const payload = '{"vendor_reference":"tx-1"}';
    const ts = '1234567890';
    const sig = computeEasyTransactSignature(payload, ts, 'wh-secret');
    expect(service.verifyWebhookSignature(payload, ts, sig)).toBe(true);
  });

  it('falls back to API secret when no webhook secret configured', () => {
    const { service } = buildService();
    service.setCredentials({ apiKey: 'k', apiSecret: 'api-secret' });
    const payload = '{"vendor_reference":"tx-1"}';
    const ts = '1234567890';
    const sig = computeEasyTransactSignature(payload, ts, 'api-secret');
    expect(service.verifyWebhookSignature(payload, ts, sig)).toBe(true);
  });

  it('rejects when no secret configured', () => {
    const { service } = buildService();
    service.setCredentials({ apiKey: 'k' });
    expect(service.verifyWebhookSignature('payload', 'ts', 'a'.repeat(64))).toBe(false);
  });
});
