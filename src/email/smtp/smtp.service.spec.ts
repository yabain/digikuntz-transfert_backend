import { SmtpService } from './smtp.service';

describe('SmtpService — protection des credentials', () => {
  function build() {
    const cryptService = {
      encryptWithPassphrase: jest.fn((v: string) => `enc(${v})`),
      decryptWithPassphrase: jest.fn((v: string) =>
        v.startsWith('enc(') ? v.slice(4, -1) : v,
      ),
    };
    const configService = {
      get: jest.fn((key: string) => {
        const map: Record<string, any> = {
          SMTP_HOST: 'smtp.example.com',
          SMTP_PORT: 587,
          SMTP_SECURE: false,
          SMTP_USER: 'no-reply@example.com',
          SMTP_PASSWORD: 'env-secret',
          SMTP_ENCRIPTION: 'tls',
          ALERT_EMAIL: 'alert@example.com',
        };
        return map[key];
      }),
    };
    const smtpModel = {
      find: jest.fn(),
      findByIdAndUpdate: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
    };
    const service = new SmtpService(
      smtpModel as any,
      configService as any,
      cryptService as any,
    );
    return { service, smtpModel, cryptService, configService };
  }

  it('ne renvoie jamais le mot de passe SMTP au client', async () => {
    const { service, smtpModel } = build();
    smtpModel.find.mockResolvedValue([
      {
        toObject: () => ({
          smtpHost: 'smtp.example.com',
          smtpUser: 'enc(no-reply@example.com)',
          smtpPassword: 'enc(real-secret)',
        }),
      },
    ]);

    const result = await service.getSmtpData();

    expect(result.smtpPassword).toBeUndefined();
    expect(result.hasSmtpPassword).toBe(true);
    expect(JSON.stringify(result)).not.toContain('real-secret');
    expect(result.smtpUser).toBe('no-reply@example.com');
  });

  it('conserve le mot de passe existant quand le champ est laissé vide', async () => {
    const { service, smtpModel, cryptService } = build();
    smtpModel.find.mockResolvedValue([
      {
        _id: 'smtp-1',
        toObject: () => ({
          smtpHost: 'smtp.example.com',
          smtpPassword: 'enc(existing)',
        }),
      },
    ]);

    await service.updateSmtpData({
      smtpHost: 'new-host.example.com',
      smtpPassword: '',
      smtpUser: '',
    });

    expect(cryptService.encryptWithPassphrase).not.toHaveBeenCalled();
    const update = smtpModel.findByIdAndUpdate.mock.calls[0][1].$set;
    expect(update).toEqual({ smtpHost: 'new-host.example.com' });
    expect(update.smtpPassword).toBeUndefined();
    expect(update.smtpUser).toBeUndefined();
  });

  it('chiffre un nouveau mot de passe une seule fois', async () => {
    const { service, smtpModel, cryptService } = build();
    smtpModel.find.mockResolvedValue([
      {
        _id: 'smtp-1',
        toObject: () => ({ smtpPassword: 'enc(existing)' }),
      },
    ]);

    await service.updateSmtpData({ smtpPassword: 'new-secret' });

    expect(cryptService.encryptWithPassphrase).toHaveBeenCalledTimes(1);
    expect(cryptService.encryptWithPassphrase).toHaveBeenCalledWith('new-secret');
    const update = smtpModel.findByIdAndUpdate.mock.calls[0][1].$set;
    expect(update.smtpPassword).toBe('enc(new-secret)');
  });

  it('resetSmtp ne chiffre pas deux fois les valeurs du .env', async () => {
    const { service, smtpModel, cryptService } = build();
    smtpModel.find.mockResolvedValue([
      { _id: 'smtp-1', toObject: () => ({ smtpPassword: 'enc(x)' }) },
    ]);

    await service.resetSmtp();

    const calls = cryptService.encryptWithPassphrase.mock.calls.map((c) => c[0]);
    expect(calls.filter((v) => v === 'env-secret')).toHaveLength(1);
    expect(calls.filter((v) => v === 'no-reply@example.com')).toHaveLength(1);
  });
});
