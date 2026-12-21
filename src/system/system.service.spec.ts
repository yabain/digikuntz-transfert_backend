import { NotFoundException } from '@nestjs/common';
import { SystemService } from './system.service';

describe('SystemService — projection publique', () => {
  function build() {
    const leanFind = jest.fn().mockResolvedValue([
      { _id: 'sys-1', invoiceTaxes: 5, racineLink: 'https://pay.example.com' },
    ]);
    const select = jest.fn().mockReturnValue({ lean: leanFind });
    const find = jest.fn().mockReturnValue({ select });

    const leanUpdate = jest.fn().mockResolvedValue({
      _id: 'sys-1',
      invoiceTaxes: 6,
      paymentGatwayAPIKey: 'should-never-leak',
      encryptedGoogleClientId: 'encrypted-client-id',
    });
    const findOneAndUpdate = jest.fn().mockReturnValue({ lean: leanUpdate });

    const leanFindOne = jest.fn().mockResolvedValue({
      twoFactorEnabled: true,
      googleLoginEnabled: true,
      encryptedGoogleClientId: 'encrypted-google-client-id',
    });
    const findOne = jest.fn().mockReturnValue({ lean: leanFindOne });
    const cryptService = {
      decryptWithPassphrase: jest.fn().mockReturnValue('client-id.apps.googleusercontent.com'),
    };

    const model = { find, findOne, findOneAndUpdate };
    const service = new SystemService(model as any, cryptService as any);
    return { service, model, select, leanUpdate, cryptService };
  }

  it('exclut paymentGatwayAPIKey et encryptedGoogleClientId de GET /system', async () => {
    const { service, select } = build();
    const result = await service.getData();

    expect(select).toHaveBeenCalledWith(
      '-paymentGatwayAPIKey -encryptedGoogleClientId',
    );
    expect(result[0].invoiceTaxes).toBe(5);
  });

  it('ne renvoie pas les champs sensibles après une mise à jour', async () => {
    const { service } = build();
    const result: any = await service.updateData({ invoiceTaxes: 6 });

    expect(result.invoiceTaxes).toBe(6);
    expect(result.paymentGatwayAPIKey).toBeUndefined();
    expect(result.encryptedGoogleClientId).toBeUndefined();
  });

  it('ignore une clé API laissée vide pour ne pas effacer la valeur existante', async () => {
    const { service, model } = build();
    await service.updateData({ invoiceTaxes: 6, paymentGatwayAPIKey: '' });

    const patch = model.findOneAndUpdate.mock.calls[0][1].$set;
    expect(patch).toEqual({ invoiceTaxes: 6 });
  });

  it('refuse une mise à jour sans champ valide', async () => {
    const { service } = build();
    await expect(service.updateData({ paymentGatwayAPIKey: '' })).rejects.toThrow(
      NotFoundException,
    );
  });

  it('renvoie le Client ID Google en clair pour le login public', async () => {
    const { service, cryptService } = build();
    const result = await service.getPublicSecuritySettings();

    expect(cryptService.decryptWithPassphrase).toHaveBeenCalledWith(
      'encrypted-google-client-id',
    );
    expect(result.googleClientId).toBe('client-id.apps.googleusercontent.com');
    // Conservé pour compatibilité avec les anciens bundles front.
    expect(result.encryptedGoogleClientId).toBe('encrypted-google-client-id');
  });
});
