import { EasyTransactWebhookController } from './easy-transact-webhook.controller';

describe('EasyTransactWebhookController', () => {
  const build = () => {
    const payinService = {
      handleWebhook: jest.fn().mockResolvedValue({ status: 'ok' }),
    };
    const controller = new EasyTransactWebhookController(payinService as any);
    return { controller, payinService };
  };

  it('reads raw body, signature and timestamp from headers', async () => {
    const { controller, payinService } = build();
    const body = { vendor_reference: 'tx-1', status: 'SUCCESS' };
    const req: any = {
      rawBody: Buffer.from(JSON.stringify(body), 'utf8'),
      headers: { 'x-signature': 'sig-1', 'x-timestamp': '1234567890' },
    };

    await controller.handleWebhook(req, body);

    expect(payinService.handleWebhook).toHaveBeenCalledWith({
      rawBody: JSON.stringify(body),
      timestamp: '1234567890',
      signature: 'sig-1',
      payload: body,
    });
  });

  it('falls back to X-Facilitator-Signature and takes the first value of array headers', async () => {
    const { controller, payinService } = build();
    const req: any = {
      rawBody: Buffer.from('{}', 'utf8'),
      headers: {
        'x-facilitator-signature': ['sig-fac', 'sig-second'],
        'x-timestamp': ['999'],
      },
    };

    await controller.handleWebhook(req, {});

    expect(payinService.handleWebhook).toHaveBeenCalledWith(
      expect.objectContaining({
        rawBody: '{}',
        timestamp: '999',
        signature: 'sig-fac',
      }),
    );
  });

  it('prefers X-Signature over X-Facilitator-Signature', async () => {
    const { controller, payinService } = build();
    const req: any = {
      rawBody: Buffer.from('{}', 'utf8'),
      headers: { 'x-signature': 'sig-main', 'x-facilitator-signature': 'sig-fac' },
    };

    await controller.handleWebhook(req, {});

    expect(payinService.handleWebhook).toHaveBeenCalledWith(
      expect.objectContaining({ signature: 'sig-main' }),
    );
  });

  it('passes empty raw body when rawBody buffer is missing', async () => {
    const { controller, payinService } = build();
    await controller.handleWebhook({ headers: {} } as any, {});

    expect(payinService.handleWebhook).toHaveBeenCalledWith({
      rawBody: '',
      timestamp: undefined,
      signature: undefined,
      payload: {},
    });
  });
});
