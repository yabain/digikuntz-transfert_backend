import { lastValueFrom, of } from 'rxjs';
import { AuditLogInterceptor } from './audit-log.interceptor';

describe('AuditLogInterceptor — redaction des secrets', () => {
  function build() {
    const auditLogs = { record: jest.fn().mockResolvedValue(undefined) };
    const interceptor = new AuditLogInterceptor(auditLogs as any);
    return { interceptor, auditLogs };
  }

  function contextFor(req: any) {
    return {
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => ({ statusCode: 201 }),
      }),
    } as any;
  }

  it('redige les credentials de passerelle dans le corps journalisé', async () => {
    const { interceptor, auditLogs } = build();
    const req = {
      method: 'POST',
      url: '/gateways',
      originalUrl: '/gateways',
      headers: {},
      user: { _id: '507f1f77bcf86cd799439011', email: 'admin@example.com', isAdmin: true },
      body: {
        name: 'Easy Transact XAF',
        type: 'easy_transact',
        currency: 'XAF',
        credentials: {
          EASY_TRANSACT_API_KEY: 'sk_live_secret',
          EASY_TRANSACT_API_SECRET: 'api-secret',
          EASY_TRANSACT_BASE_URL: 'https://api.easy-transact.net',
        },
      },
    };

    await lastValueFrom(
      interceptor.intercept(contextFor(req), { handle: () => of({ _id: 'gw-1' }) }),
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(auditLogs.record).toHaveBeenCalledTimes(1);
    const input = auditLogs.record.mock.calls[0][0];
    expect(input.metadata.requestBody.credentials).toBe('[REDACTED]');
    expect(JSON.stringify(input)).not.toContain('sk_live_secret');
    expect(JSON.stringify(input)).not.toContain('api-secret');
    expect(JSON.stringify(input)).not.toContain('https://api.easy-transact.net');
  });

  it('redige les clés sensibles imbriquées et les variantes de nommage', async () => {
    const { interceptor, auditLogs } = build();
    const req = {
      method: 'PUT',
      url: '/system/smtp',
      originalUrl: '/system/smtp',
      headers: {},
      user: { _id: '507f1f77bcf86cd799439011', isAdmin: true },
      body: {
        smtpPassword: 'smtp-secret',
        challengeToken: 'challenge',
        idToken: 'google-id-token',
        payToken: 'pay-token',
        FLUTTERWAVE_SECRET_KEY: 'flw-secret',
        ORANGE_PIN: '1234',
        publicKey: 'public',
        nested: { apiKey: 'nested-secret', amount: 100 },
      },
    };

    await lastValueFrom(
      interceptor.intercept(contextFor(req), { handle: () => of({ ok: true }) }),
    );
    await new Promise((resolve) => setImmediate(resolve));

    const body = auditLogs.record.mock.calls[0][0].metadata.requestBody;
    expect(body.smtpPassword).toBe('[REDACTED]');
    expect(body.challengeToken).toBe('[REDACTED]');
    expect(body.idToken).toBe('[REDACTED]');
    expect(body.payToken).toBe('[REDACTED]');
    expect(body.FLUTTERWAVE_SECRET_KEY).toBe('[REDACTED]');
    expect(body.ORANGE_PIN).toBe('[REDACTED]');
    expect(body.publicKey).toBe('public');
    expect(body.nested.apiKey).toBe('[REDACTED]');
    expect(body.nested.amount).toBe(100);
    expect(JSON.stringify(body)).not.toContain('smtp-secret');
    expect(JSON.stringify(body)).not.toContain('nested-secret');
  });

  it('ne journalise pas les endpoints d’authentification porteurs de mots de passe/jetons', async () => {
    const { interceptor, auditLogs } = build();
    for (const path of [
      '/auth/signin',
      '/auth/signup',
      '/auth/google',
      '/auth/verify-2fa',
      '/auth/verify-token',
    ]) {
      await lastValueFrom(
        interceptor.intercept(
          contextFor({
            method: 'POST',
            url: path,
            originalUrl: path,
            headers: {},
            body: { password: 'secret', idToken: 'token' },
          }),
          { handle: () => of({ ok: true }) },
        ),
      );
    }
    await new Promise((resolve) => setImmediate(resolve));
    expect(auditLogs.record).not.toHaveBeenCalled();
  });

  it('classe correctement les clés sensibles et non sensibles', () => {
    const { interceptor } = build();
    const isSensitive = (key: string) => (interceptor as any).isSensitiveKey(key);

    expect(isSensitive('credentials')).toBe(true);
    expect(isSensitive('FLUTTERWAVE_SECRET_KEY')).toBe(true);
    expect(isSensitive('EASY_TRANSACT_WEBHOOK_SECRET')).toBe(true);
    expect(isSensitive('ORANGE_PIN')).toBe(true);
    expect(isSensitive('smtpPassword')).toBe(true);
    expect(isSensitive('challengeToken')).toBe(true);
    expect(isSensitive('payToken')).toBe(true);
    expect(isSensitive('gatewayId')).toBe(false);
    expect(isSensitive('amount')).toBe(false);
    expect(isSensitive('currency')).toBe(false);
    expect(isSensitive('idempotencyKey')).toBe(false);
    expect(isSensitive('Key')).toBe(false);
  });
});
