import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateGatewayDto } from './create-gateway.dto';
import { GATEWAY_TYPES } from './gateway.schema';

const validPayload = {
  name: 'Easy Transact XAF',
  type: 'easy_transact',
  currency: 'XAF',
  credentials: {
    EASY_TRANSACT_API_KEY: 'sk_live_test',
    EASY_TRANSACT_API_SECRET: 'api-secret',
  },
};

describe('CreateGatewayDto — type easy_transact', () => {
  it('accepte une passerelle easy_transact en XAF avec ses credentials', async () => {
    const dto = plainToInstance(CreateGatewayDto, validPayload);

    const errors = await validate(dto);

    expect(errors).toHaveLength(0);
  });

  it('expose easy_transact dans la liste unique GATEWAY_TYPES', () => {
    expect(GATEWAY_TYPES).toContain('easy_transact');
    expect(GATEWAY_TYPES).toEqual(
      expect.arrayContaining([
        'flutterwave',
        'paystack',
        'mpesa',
        'orange_cm',
        'mtn_cm',
        'easy_transact',
      ]),
    );
  });

  it('refuse un type de passerelle inconnu', async () => {
    const dto = plainToInstance(CreateGatewayDto, {
      ...validPayload,
      type: 'not_a_gateway',
    });

    const errors = await validate(dto);

    expect(errors.some((error) => error.property === 'type')).toBe(true);
  });
});
