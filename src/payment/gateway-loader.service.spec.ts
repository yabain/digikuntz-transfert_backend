import { GatewayLoaderService } from './gateway-loader.service';

function gateway(overrides: Record<string, any>) {
  return {
    _id: overrides._id || 'gw-1',
    name: overrides.name || 'Gateway',
    type: overrides.type,
    currency: overrides.currency || 'XAF',
    isActive: overrides.isActive ?? true,
    credentials: overrides.credentials || 'encrypted',
  };
}

describe('GatewayLoaderService', () => {
  it('filters by gateway type so Flutterwave never receives EasyTransact credentials', async () => {
    const gatewayModel = {
      find: jest.fn((filter: any) => ({
        exec: jest.fn().mockResolvedValue(
          filter.type === 'flutterwave'
            ? [
                gateway({
                  _id: 'gw-fw',
                  type: 'flutterwave',
                  credentials: 'fw-encrypted',
                }),
              ]
            : [
                gateway({ _id: 'gw-et', type: 'easy_transact' }),
                gateway({ _id: 'gw-fw', type: 'flutterwave' }),
              ],
        ),
      })),
    };
    const crypt = {
      decryptWithPassphrase: jest.fn((value: string) =>
        value === 'fw-encrypted'
          ? JSON.stringify({ FLUTTERWAVE_SECRET_KEY: 'sk_fw' })
          : JSON.stringify({ EASY_TRANSACT_API_KEY: 'et-key' }),
      ),
    };

    const loader = new GatewayLoaderService(gatewayModel as any, crypt as any);
    const config = await loader.getConfig('XAF', 'flutterwave');

    expect(gatewayModel.find).toHaveBeenCalledWith({
      currency: 'XAF',
      type: 'flutterwave',
    });
    expect(config.type).toBe('flutterwave');
    expect(config.credentials.secretKey).toBe('sk_fw');
  });
});
