/**
 * Config par devise du direct-charge `/dev` (DevService.createDirectPayinTransaction).
 *
 * Couvre le routage admin « devise → méthode par défaut » :
 * - méthode Flutterwave configurée → utilisée telle quelle (débit Flutterwave direct) ;
 * - méthode native (orange_cm / mtn_cm) configurée → routée via
 *   `PayinRouteService.resolve` (persist-then-charge natif + push) ;
 * - aucune config → comportement historique inchangé (opérateur du numéro) ;
 * - méthode configurée absente / inactive → 400 `CONFIGURED_METHOD_*`.
 */
import { HttpException, HttpStatus } from '@nestjs/common';
import { DevService } from './dev.service';
import { OrangeCmService } from 'src/orange-cm/orange-cm.service';
import { TStatus } from 'src/transaction/transaction.schema';

const ORANGE_NUMBER = '691224472'; // 69x → ORANGEMONEY (CM, XAF)

const flutterwaveGateway = { _id: 'gw-flw-1', type: 'flutterwave' as const };
const orangeGateway = { _id: 'gw-orange-1', type: 'orange_cm' as const };
const easyTransactGateway = { _id: 'gw-easy-1', type: 'easy_transact' as const };

function payinMethod(overrides: Record<string, any> = {}) {
  return {
    code: 'ORANGEMONEY',
    currency: 'XAF',
    statusPayin: true,
    statusPayout: true,
    minAmount: 0,
    maxAmount: 0,
    gatewayId: flutterwaveGateway,
    ...overrides,
  };
}

function payload(overrides: Record<string, any> = {}) {
  return {
    estimation: 1000,
    currency: 'XAF',
    phone: ORANGE_NUMBER,
    email: 'payer@example.com',
    name: 'Jane Doe',
    ...overrides,
  };
}

function buildHarness(overrides: {
  configuredMethod?: Record<string, any> | null;
  nativeRouteResult?: any;
  nativeRouteError?: unknown;
  devWebhookUrl?: string;
  devFallbackUrl?: string;
  orangeCm?: any;
} = {}) {
  const transactionService = {
    validateTransactionLimit: jest.fn().mockResolvedValue(undefined),
    generateInRef: jest.fn().mockReturnValue('IN-REF-1'),
    createTransaction: jest.fn().mockImplementation(async (data: any) => ({
      _id: 'tx-1',
      estimation: data.estimation,
      taxesAmount: 20,
      paymentWithTaxes: 1020,
      invoiceTaxes: 2,
      status: TStatus.PAYINPENDING,
      createdAt: new Date('2026-11-11T10:00:00Z'),
      updatedAt: new Date('2026-11-11T10:00:00Z'),
    })),
    updateTransactionFlwTxId: jest.fn().mockResolvedValue(undefined),
    findById: jest.fn().mockResolvedValue({
      _id: 'tx-native-1',
      status: 'transaction_payin_pending',
      estimation: '1000',
      transactionRef: 'IN-NATIVE-1',
      taxesAmount: '20',
      paymentWithTaxes: '1020',
      invoiceTaxes: '2',
      createdAt: new Date('2026-11-11T10:00:00Z'),
      updatedAt: new Date('2026-11-11T10:00:00Z'),
    }),
  };
  const payinService = {
    generateTxRef: jest.fn().mockReturnValue('txDirect-1'),
    createPendingPayin: jest.fn().mockResolvedValue({}),
    getPayinByTxRef: jest.fn().mockResolvedValue({ meta: { payToken: 'pay-token-1' } }),
    markNativeCmTerminal: jest.fn().mockResolvedValue(undefined),
  };
  const fwService = {
    directMobileMoneyCharge: jest
      .fn()
      .mockResolvedValue({ status: 'success', data: { id: 99, status: 'pending' } }),
    recordChargeResult: jest.fn().mockResolvedValue({ status: 'pending', flwTxId: '99' }),
    recordChargeFailure: jest.fn().mockResolvedValue(undefined),
    fallbackToHostedAfterDirectRefusal: jest.fn().mockResolvedValue(null),
    processSuccessfulPayin: jest.fn().mockResolvedValue(undefined),
  };
  const paymentMethodService = {
    findActivePayinByCurrency: jest.fn().mockResolvedValue([]),
    findByCode: jest.fn().mockResolvedValue(null),
    findById: jest.fn().mockImplementation(async (id: string) => {
      // configuredMethod est le "résultat attendu de findById".
      if (overrides.configuredMethod === undefined || overrides.configuredMethod === null) {
        throw new (require('@nestjs/common').NotFoundException)('Payment method not found');
      }
      if (overrides.configuredMethod instanceof Error) {
        throw overrides.configuredMethod;
      }
      return overrides.configuredMethod;
    }),
  };
  const devModel = {
    findOne: jest.fn().mockResolvedValue({
      id: 'dev-1',
      userId: 'user-1',
      status: true,
      webhookUrl: overrides.devWebhookUrl ?? '',
      fallbackUrl: overrides.devFallbackUrl ?? '',
      secretKey: 'enc-sk',
      publicKey: 'enc-pk',
    }),
  };
  const userService = {
    getUserById: jest.fn().mockResolvedValue({ commissionPayer: 'customer' }),
  };
  const cryptService = { decryptWithPassphrase: jest.fn((v: string) => `dec-${v}`) };
  const auditLog = { record: jest.fn().mockResolvedValue(undefined) };
  const config = {
    get: jest.fn((key: string) => (key === 'DIRECT_CHARGE_ENABLED' ? 'true' : undefined)),
  };

  // Config System : une seule paire (devise, opérateur) configurée (XAF / ORANGEMONEY).
  const systemService = {
    getDirectChargePayinMethods: jest.fn().mockImplementation(async () => {
      if (overrides.configuredMethod === null) {
        return [];
      }
      return [{ currency: 'XAF', operator: 'ORANGEMONEY', paymentMethodId: 'abc' }];
    }),
    updateDirectChargePayinMethods: jest.fn().mockResolvedValue([]),
  };
  const payinRouteService = {
    resolve: jest.fn().mockImplementation(async () => {
      if (overrides.nativeRouteError) throw overrides.nativeRouteError;
      return (
        overrides.nativeRouteResult ?? {
          status: 'pending',
          transactionId: 'tx-native-1',
          txRef: 'txNative-1',
          amount: 1020,
          currency: 'XAF',
          provider: 'orange_cm',
          chargeStatus: 'pending',
          redirect_url: '',
        }
      );
    }),
  };

  const orangeCmService = overrides.orangeCm
    ? {
        getStatus: jest.fn().mockImplementation(async () => overrides.orangeCm),
        // mapStatusToLocal est statique sur la classe ; on le référence pour
        // satisfaire l'usage dans DevService.
        mapStatusToLocal: OrangeCmService.mapStatusToLocal,
      }
    : undefined;

  const easyTransactPayinService = {
    reconcilePayin: jest.fn().mockResolvedValue('pending'),
  };

  const service = new DevService(
    devModel as any,
    transactionService as any,
    payinService as any,
    fwService as any,
    userService as any,
    cryptService as any,
    {} as any, // balanceService
    {} as any, // payoutService
    paymentMethodService as any,
    auditLog as any,
    config as any,
    payinRouteService as any,
    systemService as any,
    overrides.orangeCm ? (orangeCmService as any) : undefined,
    easyTransactPayinService as any,
  );

  return {
    service,
    transactionService,
    payinService,
    fwService,
    paymentMethodService,
    devModel,
    systemService,
    payinRouteService,
    orangeCmService,
    easyTransactPayinService,
  };
}

describe('DevService.createDirectPayinTransaction — config devise par défaut', () => {
  let harness: ReturnType<typeof buildHarness>;

  beforeEach(() => {
    harness = buildHarness();
  });

  it('route vers la voie native orange_cm quand la paire (devise, opérateur)=XAF/ORANGEMONEY est configurée vers une méthode native', async () => {
    harness = buildHarness({
      configuredMethod: payinMethod({ gatewayId: orangeGateway }),
    });
    const methodOwner = harness.payinRouteService;

    const result = await harness.service.createDirectPayinTransaction(payload(), 'user-1');

    // Le chemin Flutterwave direct n'est pas appelé.
    expect(harness.fwService.directMobileMoneyCharge).not.toHaveBeenCalled();
    // Le routage centralisé natif est bien invoqué.
    expect(methodOwner.resolve).toHaveBeenCalledTimes(1);
    const resolveArg = methodOwner.resolve.mock.calls[0] as any[];
    expect(resolveArg[1]).toMatchObject({
      method: 'mobile_money',
      phone: ORANGE_NUMBER,
      gatewayType: 'orange_cm',
    });
    // Réponse au format /dev/direct-charge.
    expect(result).toMatchObject({
      id: 'tx-native-1',
      status: 'payin_pending',
      data: expect.objectContaining({
        provider: 'orange_cm',
        chargeStatus: 'pending',
        txRef: 'txNative-1',
      }),
    });
  });

  it('une config (XAF, ORANGEMONEY) n’affecte PAS un numéro MTN : comportement historique conservé', async () => {
    harness = buildHarness({
      configuredMethod: payinMethod({ code: 'MTN', gatewayId: flutterwaveGateway }),
    });
    harness.paymentMethodService.findActivePayinByCurrency.mockResolvedValue([
      payinMethod({ code: 'MTN', gatewayId: flutterwaveGateway }),
    ]);

    // Numéro MTN (65 0...) → opérateur MTN → la config (XAF, ORANGEMONEY) ne
    // s'applique PAS → débit Flutterwave historique par opérateur.
    const result = await harness.service.createDirectPayinTransaction(
      payload({ phone: '650000000' }),
      'user-1',
    );

    expect(harness.fwService.directMobileMoneyCharge).toHaveBeenCalledWith(
      expect.objectContaining({ network: 'MTN', currency: 'XAF', phone: '650000000' }),
    );
    expect(harness.payinRouteService.resolve).not.toHaveBeenCalled();
    expect(result.data.paymentMethodCode).toBe('MTN');
  });

  it('utilise la méthode Flutterwave configurée pour la paire (débit direct)', async () => {
    harness = buildHarness({
      configuredMethod: payinMethod({ code: 'ORANGEMONEY', gatewayId: flutterwaveGateway }),
    });

    const result = await harness.service.createDirectPayinTransaction(payload(), 'user-1');

    expect(harness.fwService.directMobileMoneyCharge).toHaveBeenCalledTimes(1);
    expect(harness.fwService.directMobileMoneyCharge).toHaveBeenCalledWith(
      expect.objectContaining({ network: 'ORANGEMONEY', currency: 'XAF', phone: ORANGE_NUMBER }),
    );
    expect(result.data.paymentMethodCode).toBe('ORANGEMONEY');
  });

  it('sans config, conserve le comportement historique (sélection par opérateur)', async () => {
    harness = buildHarness({ configuredMethod: null });
    harness.paymentMethodService.findActivePayinByCurrency.mockResolvedValue([
      payinMethod({ gatewayId: flutterwaveGateway }),
    ]);

    const result = await harness.service.createDirectPayinTransaction(payload(), 'user-1');

    expect(harness.fwService.directMobileMoneyCharge).toHaveBeenCalledTimes(1);
    expect(harness.payinRouteService.resolve).not.toHaveBeenCalled();
    expect(result.data.paymentMethodCode).toBe('ORANGEMONEY');
  });

  it('la transaction native reçoit le callbackUrl (webhook du dev) et la commissionPayer', async () => {
    harness = buildHarness({
      configuredMethod: payinMethod({ gatewayId: orangeGateway }),
      devWebhookUrl: 'https://client.example.com/webhook',
    });
    const methodOwner = harness.payinRouteService;

    await harness.service.createDirectPayinTransaction(payload(), 'user-1');

    expect(methodOwner.resolve).toHaveBeenCalledTimes(1);
    const transactionArg = methodOwner.resolve.mock.calls[0][0] as any;
    // Le callbackUrl de la transaction porte le webhookUrl du dev → la
    // TransactionService.sendCallback notifiera l'app externe du statut.
    expect(transactionArg.callbackUrl).toBe('https://client.example.com/webhook');
    // Commission payeur résolue comme le chemin Flutterwave.
    expect(transactionArg.commissionPayer).toBe('customer');
  });

  it('répond immédiatement en pending, puis crédite en arrière-plan quand Orange confirme SUCCESSFUL', async () => {
    harness = buildHarness({
      configuredMethod: payinMethod({ gatewayId: orangeGateway }),
      devWebhookUrl: 'https://client.example.com/webhook',
      orangeCm: { status: 'SUCCESSFUL' },
    });

    const result = await harness.service.createDirectPayinTransaction(payload(), 'user-1');

    // La réponse est immédiate (pending) : le polling async ne bloque pas la requête.
    expect(result.data.chargeStatus).toBe('pending');
    // Le premier tick du polling (immédiat) confirme SUCCESSFUL → crédit idempotent.
    // On laisse les microtasks/le premier tick s'exécuter.
    await new Promise((r) => setTimeout(r, 30));
    expect(harness.fwService.processSuccessfulPayin).toHaveBeenCalled();
    expect(harness.payinService.markNativeCmTerminal).toHaveBeenCalledWith(
      'txNative-1',
      expect.anything(),
      expect.anything(),
    );
  });

  it('route vers la voie native easy_transact quand la méthode configurée pointe sur une passerelle easy_transact', async () => {
    harness = buildHarness({
      configuredMethod: payinMethod({ code: 'EASY_TRANSACT', gatewayId: easyTransactGateway }),
      nativeRouteResult: {
        status: 'pending',
        transactionId: 'tx-native-1',
        txRef: 'txEt-1',
        amount: 1020,
        currency: 'XAF',
        provider: 'easy_transact',
        chargeStatus: 'pending',
        redirect_url: '',
      },
    });

    const result = await harness.service.createDirectPayinTransaction(payload(), 'user-1');

    expect(harness.fwService.directMobileMoneyCharge).not.toHaveBeenCalled();
    expect(harness.payinRouteService.resolve).toHaveBeenCalledTimes(1);
    expect(harness.payinRouteService.resolve.mock.calls[0][1]).toMatchObject({
      method: 'mobile_money',
      phone: ORANGE_NUMBER,
      gatewayType: 'easy_transact',
    });
    expect(result).toMatchObject({
      id: 'tx-native-1',
      status: 'payin_pending',
      data: expect.objectContaining({
        provider: 'easy_transact',
        payinMode: 'easy_transact',
        paymentMethodCode: 'EASY_TRANSACT',
        chargeStatus: 'pending',
        txRef: 'txEt-1',
      }),
    });
  });

  it('déclenche le polling rapide EasyTransact sur un payin pending', async () => {
    harness = buildHarness({
      configuredMethod: payinMethod({ code: 'EASY_TRANSACT', gatewayId: easyTransactGateway }),
      nativeRouteResult: {
        status: 'pending',
        transactionId: 'tx-native-1',
        txRef: 'txEt-1',
        amount: 1020,
        currency: 'XAF',
        provider: 'easy_transact',
        chargeStatus: 'pending',
        redirect_url: '',
      },
    });

    await harness.service.createDirectPayinTransaction(payload(), 'user-1');
    await new Promise((r) => setTimeout(r, 30));

    expect(harness.easyTransactPayinService.reconcilePayin).toHaveBeenCalledWith('txEt-1');
  });

  it('refuse 400 CONFIGURED_METHOD_DISABLED si la méthode configurée n’est pas active au payin', async () => {
    harness = buildHarness({
      configuredMethod: payinMethod({ gatewayId: orangeGateway, statusPayin: false }),
    });

    const error = await captureError(
      harness.service.createDirectPayinTransaction(payload(), 'user-1'),
    );

    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(HttpStatus.BAD_REQUEST);
    expect(error.getResponse()).toMatchObject({ code: 'CONFIGURED_METHOD_DISABLED' });
    expect(harness.fwService.directMobileMoneyCharge).not.toHaveBeenCalled();
    expect(harness.payinRouteService.resolve).not.toHaveBeenCalled();
  });

  it('refuse 400 CONFIGURED_METHOD_NOT_FOUND si la méthode configurée n’existe plus', async () => {
    harness = buildHarness({
      configuredMethod: new (require('@nestjs/common').NotFoundException)('Payment method not found') as any,
    });

    const error = await captureError(
      harness.service.createDirectPayinTransaction(payload(), 'user-1'),
    );

    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(HttpStatus.BAD_REQUEST);
    expect(error.getResponse()).toMatchObject({ code: 'CONFIGURED_METHOD_NOT_FOUND' });
  });
});

async function captureError(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to reject');
}