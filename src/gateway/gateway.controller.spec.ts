import { GatewayController } from './gateway.controller';

describe('GatewayController — exposition des credentials', () => {
  const sanitizedGateway = {
    _id: 'gw-1',
    name: 'Easy Transact XAF',
    description: '',
    imageUrl: '',
    type: 'easy_transact',
    currency: 'XAF',
    isActive: true,
    providerCommission: 0,
    hasCredentials: true,
    configuredCredentialKeys: ['EASY_TRANSACT_API_KEY'],
  };

  function buildController() {
    const gatewayService = {
      findAll: jest.fn().mockResolvedValue([sanitizedGateway]),
      findById: jest.fn().mockResolvedValue(sanitizedGateway),
    };
    return {
      controller: new GatewayController(gatewayService as any),
      gatewayService,
    };
  }

  it('un administrateur ne reçoit jamais les valeurs des credentials', async () => {
    const { controller } = buildController();
    const result: any = await controller.findAll({ user: { isAdmin: true } });

    expect(result[0].credentials).toBeUndefined();
    expect(result[0].configuredCredentialKeys).toEqual(['EASY_TRANSACT_API_KEY']);
  });

  it('un non-administrateur reçoit une projection sans clés configurées ni credentials', async () => {
    const { controller } = buildController();
    const result: any = await controller.findAll({ user: { isAdmin: false } });

    expect(result[0].credentials).toBeUndefined();
    expect(result[0].configuredCredentialKeys).toBeUndefined();
    expect(result[0].hasCredentials).toBe(true);
  });
});
