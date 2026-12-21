import { ConflictException } from '@nestjs/common';
import { CryptService } from './crypt.service';

describe('CryptService — rotation de clé', () => {
  const originalKey = process.env.CRYPT_KEY;
  const originalPrevious = process.env.CRYPT_KEY_PREVIOUS;

  afterEach(() => {
    if (originalKey === undefined) delete process.env.CRYPT_KEY;
    else process.env.CRYPT_KEY = originalKey;
    if (originalPrevious === undefined) delete process.env.CRYPT_KEY_PREVIOUS;
    else process.env.CRYPT_KEY_PREVIOUS = originalPrevious;
  });

  it('déchiffre avec CRYPT_KEY_PREVIOUS et chiffre avec CRYPT_KEY', () => {
    process.env.CRYPT_KEY = 'ancienne-cle-de-test-0000000000';
    delete process.env.CRYPT_KEY_PREVIOUS;
    const oldService = new CryptService();
    const payload = oldService.encryptWithPassphrase('secret-passerelle');

    process.env.CRYPT_KEY = 'nouvelle-cle-de-test-1111111111';
    process.env.CRYPT_KEY_PREVIOUS = 'ancienne-cle-de-test-0000000000';
    const newService = new CryptService();

    expect(newService.decryptWithPassphrase(payload)).toBe('secret-passerelle');
    const reencrypted = newService.encryptWithPassphrase('secret-passerelle');
    expect(reencrypted).not.toBe(payload);

    process.env.CRYPT_KEY = 'nouvelle-cle-de-test-1111111111';
    delete process.env.CRYPT_KEY_PREVIOUS;
    const rotatedService = new CryptService();
    expect(rotatedService.decryptWithPassphrase(reencrypted)).toBe('secret-passerelle');
    expect(() => rotatedService.decryptWithPassphrase(payload)).toThrow(
      ConflictException,
    );
  });

  it('refuse un payload altéré', () => {
    process.env.CRYPT_KEY = 'cle-de-test-000000000000000000';
    delete process.env.CRYPT_KEY_PREVIOUS;
    const service = new CryptService();
    const payload = service.encryptWithPassphrase('secret');
    const parts = payload.split(':');
    parts[2] = Buffer.from('altere').toString('base64');
    expect(() => service.decryptWithPassphrase(parts.join(':'))).toThrow(
      ConflictException,
    );
  });
});
