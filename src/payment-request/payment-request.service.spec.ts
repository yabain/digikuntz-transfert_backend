import { BadRequestException } from '@nestjs/common';
import { PaymentRequestService } from './payment-request.service';

const EASY_TRANSACT_GATEWAY_ID = '6b270d559815bcd369989c12';
const FLUTTERWAVE_GATEWAY_ID = '6a5157af772765b7a2958693';
const TX_ID = '6b28f66ae7b1333fb6e6948f';

function buildService(overrides?: {
  rows?: any[];
  method?: any;
  requestedGateway?: any;
}) {
  const paymentRequestModel = {
    findOneAndUpdate: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue({ _id: 'pr-1' }),
    })),
  };
  const transactionModel = {
    updateOne: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(undefined),
    })),
  };
  const userService = {
    getUserById: jest.fn().mockResolvedValue({
      _id: 'user-1',
      name: 'Test User',
      email: 'test@example.com',
      commissionPayer: 'customer',
      countryId: {
        name: 'Cameroon',
        currency: 'XAF',
        code: '237',
        iso2: 'CM',
      },
    }),
  };
  const payinRoute = {
    resolve: jest.fn().mockResolvedValue({
      transactionId: TX_ID,
      chargeStatus: 'pending',
      status: 'pending',
    }),
  };
  const gatewayModel = {
    findById: jest.fn(() => ({
      lean: () => ({
        exec: jest
          .fn()
          .mockResolvedValue(
            overrides?.requestedGateway ?? {
              _id: FLUTTERWAVE_GATEWAY_ID,
              type: 'flutterwave',
              currency: 'XAF',
              isActive: true,
            },
          ),
      }),
    })),
  };
  const systemService = {
    getDirectChargePayinMethods: jest
      .fn()
      .mockResolvedValue(overrides?.rows ?? []),
  };
  const paymentMethodService = {
    findById: jest.fn().mockResolvedValue(overrides?.method),
  };

  const service = new PaymentRequestService(
    paymentRequestModel as any,
    transactionModel as any,
    userService as any,
    {} as any,
    payinRoute as any,
    gatewayModel as any,
    systemService as any,
    paymentMethodService as any,
  );

  return {
    service,
    payinRoute,
    systemService,
    paymentMethodService,
    gatewayModel,
  };
}

const baseDto = {
  email: 'payer@example.com',
  amount: 500,
  paymentMethod: 'mobile_money' as const,
  mobile_money: { phone: '+237673019986', provider: 'MOMO' },
  gatewayId: FLUTTERWAVE_GATEWAY_ID,
  commissionPayer: 'customer' as const,
};

describe('PaymentRequestService — direct-charge routing', () => {
  it('routes an MTN payment request to the EasyTransact default method gateway', async () => {
    const { service, payinRoute, paymentMethodService } = buildService({
      rows: [
        {
          currency: 'XAF',
          operator: 'MTN',
          paymentMethodId: 'method-mtn',
        },
      ],
      method: {
        _id: 'method-mtn',
        code: 'MTN',
        currency: 'XAF',
        statusPayin: true,
        type: 'mobile',
        gatewayId: {
          _id: EASY_TRANSACT_GATEWAY_ID,
          type: 'easy_transact',
          currency: 'XAF',
          isActive: true,
        },
      },
    });

    await service.createCurrentUserPaymentRequest('user-1', baseDto as any);

    expect(paymentMethodService.findById).toHaveBeenCalledWith('method-mtn');
    expect(payinRoute.resolve).toHaveBeenCalledTimes(1);
    const [transactionData, payer, context] = payinRoute.resolve.mock.calls[0];
    expect(transactionData.gatewayId).toBe(EASY_TRANSACT_GATEWAY_ID);
    expect(payer).toEqual(
      expect.objectContaining({
        method: 'mobile_money',
        gatewayType: 'easy_transact',
        network: 'MTN',
        country: 'CM',
      }),
    );
    expect(context.flow).toBe('payment_request');
  });

  it('routes an Orange Money payment request to the EasyTransact default method gateway', async () => {
    const { service, payinRoute } = buildService({
      rows: [
        {
          currency: 'XAF',
          operator: 'ORANGEMONEY',
          paymentMethodId: 'method-om',
        },
      ],
      method: {
        _id: 'method-om',
        code: 'ORANGEMONEY',
        currency: 'XAF',
        statusPayin: true,
        type: 'mobile',
        gatewayId: {
          _id: EASY_TRANSACT_GATEWAY_ID,
          type: 'easy_transact',
          currency: 'XAF',
          isActive: true,
        },
      },
    });

    await service.createCurrentUserPaymentRequest('user-1', {
      ...baseDto,
      mobile_money: { phone: '+237691224472', provider: 'ORANGEMONEY' },
    } as any);

    const [transactionData, payer] = payinRoute.resolve.mock.calls[0];
    expect(transactionData.gatewayId).toBe(EASY_TRANSACT_GATEWAY_ID);
    expect(payer.gatewayType).toBe('easy_transact');
    expect(payer.network).toBe('ORANGEMONEY');
  });

  it('falls back to the selected EasyTransact gateway when no default method is configured', async () => {
    const { service, payinRoute, systemService } = buildService({
      rows: [],
      requestedGateway: {
        _id: EASY_TRANSACT_GATEWAY_ID,
        type: 'easy_transact',
        currency: 'XAF',
        isActive: true,
      },
    });

    await service.createCurrentUserPaymentRequest('user-1', {
      ...baseDto,
      gatewayId: EASY_TRANSACT_GATEWAY_ID,
    } as any);

    expect(systemService.getDirectChargePayinMethods).toHaveBeenCalled();
    const [transactionData, payer] = payinRoute.resolve.mock.calls[0];
    expect(transactionData.gatewayId).toBe(EASY_TRANSACT_GATEWAY_ID);
    expect(payer.gatewayType).toBe('easy_transact');
  });

  it('fails explicitly when the configured default method is disabled for payin', async () => {
    const { service, payinRoute } = buildService({
      rows: [
        {
          currency: 'XAF',
          operator: 'MTN',
          paymentMethodId: 'method-mtn',
        },
      ],
      method: {
        _id: 'method-mtn',
        code: 'MTN',
        currency: 'XAF',
        statusPayin: false,
        gatewayId: {
          _id: EASY_TRANSACT_GATEWAY_ID,
          type: 'easy_transact',
          currency: 'XAF',
          isActive: true,
        },
      },
    });

    await expect(
      service.createCurrentUserPaymentRequest('user-1', baseDto as any),
    ).rejects.toMatchObject({
      response: { code: 'CONFIGURED_METHOD_DISABLED' },
    });
    expect(payinRoute.resolve).not.toHaveBeenCalled();
  });

  it('leaves hosted/card payment requests unchanged', async () => {
    const { service, payinRoute, systemService } = buildService();

    await service.createCurrentUserPaymentRequest('user-1', {
      ...baseDto,
      paymentMethod: 'card',
    } as any);

    expect(systemService.getDirectChargePayinMethods).not.toHaveBeenCalled();
    const [transactionData, payer] = payinRoute.resolve.mock.calls[0];
    expect(transactionData.gatewayId).toBe(FLUTTERWAVE_GATEWAY_ID);
    expect(payer.gatewayType).toBeUndefined();
  });
});
