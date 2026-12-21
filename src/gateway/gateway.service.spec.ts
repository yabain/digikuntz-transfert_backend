import { GatewayService } from './gateway.service';
import { CryptService } from '../dev/crypt.service';

describe('GatewayService — credentials jamais exposés', () => {
  const passphrase = 'test-crypt-key';
  const originalIterations = (CryptService as any).PBKDF2_ITERS;
  let crypt: CryptService;

  beforeAll(() => {
    // Réduit le coût PBKDF2 (100k itérations) pour garder la suite rapide ;
    // la robustesse de l'algorithme n'est pas ce qui est testé ici.
    (CryptService as any).PBKDF2_ITERS = 10;
  });

  afterAll(() => {
    (CryptService as any).PBKDF2_ITERS = originalIterations;
  });

  beforeEach(() => {
    crypt = new CryptService();
    (crypt as any).cryptKey = passphrase;
  });

  function encrypted(creds: Record<string, any>): string {
    return crypt.encryptWithPassphrase(JSON.stringify(creds), passphrase);
  }

  function makeDoc(overrides: Record<string, any> = {}) {
    const base: Record<string, any> = {
      _id: 'gw-1',
      name: 'Easy Transact XAF',
      description: '',
      imageUrl: '',
      type: 'easy_transact',
      currency: 'XAF',
      isActive: true,
      providerCommission: 0,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
      ...overrides,
    };
    return {
      ...base,
      toObject: () => ({ ...base }),
    };
  }

  it('create chiffre les credentials en base et ne renvoie aucune valeur secrète', async () => {
    const save = jest.fn(function (this: any) {
      return Promise.resolve(this);
    });
    const GatewayModel: any = jest
      .fn()
      .mockImplementation((data: any) => ({ ...data, save }));

    const service = new GatewayService(GatewayModel, crypt);
    const result: any = await service.create({
      name: 'Easy Transact XAF',
      type: 'easy_transact',
      currency: 'XAF',
      credentials: {
        EASY_TRANSACT_API_KEY: 'sk_live_secret',
        EASY_TRANSACT_WEBHOOK_SECRET: 'whsec_secret',
      },
    } as any);

    // Ce qui part en base est bien le chiffré, jamais le clair.
    const persisted = GatewayModel.mock.calls[0][0];
    expect(typeof persisted.credentials).toBe('string');
    expect(persisted.credentials).not.toContain('sk_live_secret');
    expect(
      JSON.parse(crypt.decryptWithPassphrase(persisted.credentials, passphrase)),
    ).toEqual({
      EASY_TRANSACT_API_KEY: 'sk_live_secret',
      EASY_TRANSACT_WEBHOOK_SECRET: 'whsec_secret',
    });

    // La réponse API ne contient ni credentials ni valeurs secrètes.
    expect(result.credentials).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('sk_live_secret');
    expect(JSON.stringify(result)).not.toContain('whsec_secret');
    expect(result.hasCredentials).toBe(true);
    expect(result.configuredCredentialKeys).toEqual(
      expect.arrayContaining([
        'EASY_TRANSACT_API_KEY',
        'EASY_TRANSACT_WEBHOOK_SECRET',
      ]),
    );
  });

  it('findAll ne renvoie que les noms de clés configurées, jamais les valeurs', async () => {
    const doc = makeDoc({
      credentials: encrypted({
        FLUTTERWAVE_SECRET_KEY: 'flw_secret',
        FLUTTERWAVE_PUBLIC_KEY: 'flw_public',
        FLUTTERWAVE_ACCOUNT_NAME: '',
      }),
    });
    const GatewayModel: any = {
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue([doc]) }),
      }),
    };

    const service = new GatewayService(GatewayModel, crypt);
    const [gateway]: any[] = await service.findAll();

    expect(gateway.credentials).toBeUndefined();
    expect(JSON.stringify(gateway)).not.toContain('flw_secret');
    expect(JSON.stringify(gateway)).not.toContain('flw_public');
    expect(gateway.hasCredentials).toBe(true);
    // Une valeur vide n'est pas considérée comme configurée.
    expect(gateway.configuredCredentialKeys).toEqual([
      'FLUTTERWAVE_SECRET_KEY',
      'FLUTTERWAVE_PUBLIC_KEY',
    ]);
  });

  it('findById ne renvoie pas les credentials déchiffrés', async () => {
    const doc = makeDoc({
      credentials: encrypted({ EASY_TRANSACT_API_KEY: 'sk_live_secret' }),
    });
    const GatewayModel: any = {
      findById: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(doc),
      }),
    };

    const service = new GatewayService(GatewayModel, crypt);
    const gateway: any = await service.findById('gw-1');

    expect(gateway.credentials).toBeUndefined();
    expect(JSON.stringify(gateway)).not.toContain('sk_live_secret');
    expect(gateway.configuredCredentialKeys).toEqual(['EASY_TRANSACT_API_KEY']);
  });

  it('update fusionne les credentials partiels sans effacer les clés non envoyées', async () => {
    const existingFields = {
      _id: 'gw-1',
      name: 'Easy Transact XAF',
      type: 'easy_transact',
      currency: 'XAF',
      credentials: encrypted({
        EASY_TRANSACT_API_KEY: 'old-key',
        EASY_TRANSACT_BASE_URL: 'https://custom.example',
      }),
    };
    const existing = makeDoc(existingFields);
    const findById = jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(existing),
    });
    const findByIdAndUpdate = jest.fn().mockImplementation((_id: string, update: any) => ({
      exec: jest.fn().mockResolvedValue(
        makeDoc({ ...existingFields, ...update.$set }),
      ),
    }));
    const GatewayModel: any = { findById, findByIdAndUpdate };

    const service = new GatewayService(GatewayModel, crypt);
    const result: any = await service.update('gw-1', {
      name: 'Renamed',
      credentials: {
        EASY_TRANSACT_API_KEY: 'new-key',
        EASY_TRANSACT_COUNTRY_CODE: '',
        EASY_TRANSACT_SERVICE_CODE_PAYIN: 'CASH_IN',
      },
    } as any);

    const updateArg = findByIdAndUpdate.mock.calls[0][1];
    const savedCreds = JSON.parse(
      crypt.decryptWithPassphrase(updateArg.$set.credentials, passphrase),
    );
    expect(savedCreds).toEqual({
      EASY_TRANSACT_API_KEY: 'new-key',
      EASY_TRANSACT_BASE_URL: 'https://custom.example',
      EASY_TRANSACT_SERVICE_CODE_PAYIN: 'CASH_IN',
    });

    expect(result.credentials).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('new-key');
    expect(result.configuredCredentialKeys).toEqual(
      expect.arrayContaining([
        'EASY_TRANSACT_API_KEY',
        'EASY_TRANSACT_BASE_URL',
        'EASY_TRANSACT_SERVICE_CODE_PAYIN',
      ]),
    );
  });

  it('update avec credentials vide conserve les credentials existants', async () => {
    const existingFields = {
      _id: 'gw-1',
      type: 'easy_transact',
      credentials: encrypted({ EASY_TRANSACT_API_KEY: 'keep-me' }),
    };
    const GatewayModel: any = {
      findById: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(makeDoc(existingFields)),
      }),
      findByIdAndUpdate: jest.fn().mockImplementation((_id: string, update: any) => ({
        exec: jest.fn().mockResolvedValue(
          makeDoc({ ...existingFields, ...update.$set }),
        ),
      })),
    };

    const service = new GatewayService(GatewayModel, crypt);
    await service.update('gw-1', { credentials: {} } as any);

    const updateArg = GatewayModel.findByIdAndUpdate.mock.calls[0][1];
    const savedCreds = JSON.parse(
      crypt.decryptWithPassphrase(updateArg.$set.credentials, passphrase),
    );
    expect(savedCreds).toEqual({ EASY_TRANSACT_API_KEY: 'keep-me' });
  });

  it('update accepte null pour supprimer explicitement une clé', async () => {
    const existingFields = {
      _id: 'gw-1',
      type: 'easy_transact',
      credentials: encrypted({
        EASY_TRANSACT_API_KEY: 'keep-me',
        EASY_TRANSACT_WEBHOOK_SECRET: 'remove-me',
      }),
    };
    const GatewayModel: any = {
      findById: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(makeDoc(existingFields)),
      }),
      findByIdAndUpdate: jest.fn().mockImplementation((_id: string, update: any) => ({
        exec: jest.fn().mockResolvedValue(
          makeDoc({ ...existingFields, ...update.$set }),
        ),
      })),
    };

    const service = new GatewayService(GatewayModel, crypt);
    await service.update('gw-1', {
      credentials: { EASY_TRANSACT_WEBHOOK_SECRET: null },
    } as any);

    const updateArg = GatewayModel.findByIdAndUpdate.mock.calls[0][1];
    const savedCreds = JSON.parse(
      crypt.decryptWithPassphrase(updateArg.$set.credentials, passphrase),
    );
    expect(savedCreds).toEqual({ EASY_TRANSACT_API_KEY: 'keep-me' });
  });

  it('update qui change de type repart des nouveaux credentials (sans ceux de l’ancien type)', async () => {
    const existingFields = {
      _id: 'gw-1',
      type: 'flutterwave',
      credentials: encrypted({ FLUTTERWAVE_SECRET_KEY: 'flw-old' }),
    };
    const GatewayModel: any = {
      findById: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(makeDoc(existingFields)),
      }),
      findByIdAndUpdate: jest.fn().mockImplementation((_id: string, update: any) => ({
        exec: jest.fn().mockResolvedValue(
          makeDoc({ ...existingFields, ...update.$set }),
        ),
      })),
    };

    const service = new GatewayService(GatewayModel, crypt);
    await service.update('gw-1', {
      type: 'easy_transact',
      credentials: { EASY_TRANSACT_API_KEY: 'sk_new' },
    } as any);

    const updateArg = GatewayModel.findByIdAndUpdate.mock.calls[0][1];
    const savedCreds = JSON.parse(
      crypt.decryptWithPassphrase(updateArg.$set.credentials, passphrase),
    );
    expect(savedCreds).toEqual({ EASY_TRANSACT_API_KEY: 'sk_new' });
  });

  it('credentials illisibles (CRYPT_KEY changée) ne font pas fuiter et renvoient une liste vide', async () => {
    const doc = makeDoc({ credentials: 'corrupted:payload' });
    const GatewayModel: any = {
      findById: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(doc),
      }),
    };

    const service = new GatewayService(GatewayModel, crypt);
    const gateway: any = await service.findById('gw-1');

    expect(gateway.credentials).toBeUndefined();
    expect(gateway.hasCredentials).toBe(false);
    expect(gateway.configuredCredentialKeys).toEqual([]);
  });
});
