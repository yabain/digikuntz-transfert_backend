import { HttpException, HttpStatus } from '@nestjs/common';
import { EasyTransactProvider } from './easy-transact.provider';

describe('EasyTransactProvider', () => {
  let provider: EasyTransactProvider;
  let easyTransactService: any;
  let flutterwaveService: any;

  beforeEach(() => {
    easyTransactService = {
      setCredentials: jest.fn(),
      isConfigured: jest.fn(() => true),
      getCountryCode: jest.fn(() => 'CM'),
      getPayinServiceCode: jest.fn(() => 'CASH_IN'),
      getPayoutServiceCode: jest.fn(() => 'CASH_OUT'),
      initiateTransaction: jest.fn().mockResolvedValue({
        status: 'INITIATED',
        vendorReference: 'tx-1',
        raw: { status: 'INITIATED' },
      }),
      getTransactionStatus: jest.fn().mockResolvedValue({
        status: 'SUCCESS',
        data: { status: 'SUCCESS' },
        raw: { status: 'SUCCESS' },
      }),
    };
    flutterwaveService = {
      payout: jest.fn().mockResolvedValue({ _id: 'tx-1' }),
      verifyPayout: jest.fn().mockResolvedValue({ reference: 'payout-1' }),
    };
    provider = new EasyTransactProvider(
      easyTransactService,
      flutterwaveService,
    );
  });

  describe('setCredentials', () => {
    it('delegates to the service', () => {
      const creds = { apiKey: 'key' };
      provider.setCredentials(creds);
      expect(easyTransactService.setCredentials).toHaveBeenCalledWith(creds);
    });
  });

  describe('createPayin', () => {
    it('sends expected payload and returns provider reference', async () => {
      const result = await provider.createPayin(
        {
          estimation: 100,
          currency: 'XAF',
          senderContact: '691224472',
          txRef: 'tx-1',
        },
        'user-1',
      );

      expect(easyTransactService.initiateTransaction).toHaveBeenCalledWith({
        amount: '100',
        currency_code: 'XAF',
        service_code: 'CASH_IN',
        country_code: 'CM',
        sender_number: '237691224472',
        receiver_number: '237691224472',
        vendor_reference: 'tx-1',
      });
      expect(result).toEqual(
        expect.objectContaining({
          status: 'pending',
          provider: 'easy_transact',
          vendorReference: 'tx-1',
        }),
      );
    });

    it('maps a SUCCESS response to successful', async () => {
      easyTransactService.initiateTransaction.mockResolvedValue({
        status: 'SUCCESS',
        vendorReference: 'tx-1',
        raw: {},
      });
      const result = await provider.createPayin(
        {
          estimation: 100,
          currency: 'XAF',
          senderContact: '691224472',
          txRef: 'tx-1',
        },
        'user-1',
      );
      expect(result.status).toBe('successful');
    });

    it('passes network_code when provided', async () => {
      await provider.createPayin(
        {
          estimation: 100,
          currency: 'XAF',
          senderContact: '691224472',
          txRef: 'tx-1',
          networkCode: 'MTN',
        },
        'user-1',
      );
      expect(easyTransactService.initiateTransaction).toHaveBeenCalledWith(
        expect.objectContaining({ network_code: 'MTN' }),
      );
    });

    it('throws 400 when amount is not positive', async () => {
      await expect(
        provider.createPayin(
          { estimation: 0, currency: 'XAF', senderContact: '691224472' },
          'user-1',
        ),
      ).rejects.toBeInstanceOf(HttpException);
    });

    it('throws 400 when phone is missing', async () => {
      await expect(
        provider.createPayin({ estimation: 100, currency: 'XAF' }, 'user-1'),
      ).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST });
    });
  });

  describe('verifyPayin / checkPayinStatus', () => {
    it('maps upstream status and calls getTransactionStatus', async () => {
      const result = await provider.verifyPayin('tx-1');
      expect(result).toEqual(
        expect.objectContaining({
          status: 'successful',
          upstreamStatus: 'SUCCESS',
        }),
      );
      expect(easyTransactService.getTransactionStatus).toHaveBeenCalledWith(
        'tx-1',
      );
    });

    it('checkPayinStatus delegates and prefers flwTxId', async () => {
      await provider.checkPayinStatus('tx-1', 'flw-9');
      expect(easyTransactService.getTransactionStatus).toHaveBeenCalledWith(
        'flw-9',
      );
    });
  });

  describe('payout', () => {
    it('delegates payout initiation to the shared payout router', async () => {
      const result = await provider.payout('tx-1', 'user-1', true);

      expect(flutterwaveService.payout).toHaveBeenCalledWith(
        'tx-1',
        'user-1',
        true,
      );
      expect(result).toEqual({ _id: 'tx-1' });
    });

    it('delegates verifyPayout to the shared payout verifier', async () => {
      const result = await provider.verifyPayout('payout-1', true, 'flw-1');

      expect(flutterwaveService.verifyPayout).toHaveBeenCalledWith(
        'payout-1',
        true,
        'flw-1',
      );
      expect(result).toEqual({ reference: 'payout-1' });
    });
  });

  describe('unsupported operations', () => {
    it('processSuccessfulPayin throws 501', () => {
      expect(() => provider.processSuccessfulPayin({}, 'tx-1')).toThrow(
        HttpException,
      );
    });

    it('getBalance throws 501', () => {
      try {
        provider.getBalance('XAF', 'CM');
        fail('expected throw');
      } catch (e: any) {
        expect(e.getStatus()).toBe(HttpStatus.NOT_IMPLEMENTED);
      }
    });

    it('listPayinTransactions throws 501', () => {
      try {
        provider.listPayinTransactions('CM');
        fail('expected throw');
      } catch (e: any) {
        expect(e.getStatus()).toBe(HttpStatus.NOT_IMPLEMENTED);
      }
    });
  });
});
