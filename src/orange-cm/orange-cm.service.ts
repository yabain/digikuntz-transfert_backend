import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import * as https from 'https';
import * as tls from 'tls';
import * as fs from 'fs';

/**
 * Service natif « Orange Money Cameroun » (Orange CM).
 *
 * S'appuie sur l'API Orange Money Core (apistore Orange Cameroun), le même
 * modèle que le backend `nestjs-om-backend` :
 *
 *   - credentials OAuth2 : `ORANGE_CLIENT_ID` / `ORANGE_CLIENT_SECRET`
 *     (Consumer Key / Consumer Secret apistore, envoyés en Basic auth) ;
 *   - jeton statique `ORANGE_X_AUTH_TOKEN` (header X-AUTH-TOKEN) ;
 *   - marchand : `ORANGE_CHANNEL_USER_MSISDN` + `ORANGE_PIN` ;
 *   - endpoints SÉPARÉS : token sur `ORANGE_TOKEN_URL`
 *     (défaut https://apistore.orange.cm/oauth2/token) et API sur
 *     `ORANGE_BASE_URL` (défaut https://apistore-gateway.orange.cm) +
 *     `ORANGE_API_VERSION` (défaut 1.0.2) — les deux domaines sont distincts,
 *     un `path` unique ne suffit pas ;
 *   - TLS : `apistore.orange.cm` ne renvoie pas le certificat intermédiaire
 *     DigiCert (UNABLE_TO_VERIFY_LEAF_SIGNATURE sous Node). On complète la
 *     liste des racines avec `ORANGE_CA_CERT` (contenu PEM) ou
 *     `ORANGE_CA_CERT_PATH` (fichier), SANS JAMAIS désactiver la vérification.
 *
 * Flux : OAuth `token` (Basic client_id:client_secret) → `mp/init` (payToken)
 * → `mp/pay` (débit) → `mp/push/{payToken}` (push USSD systématique) →
 * `paymentstatus/{payToken}` (vérification). Le push est déclenché
 * systématiquement après chaque débit, en best-effort (un échec de push ne
 * fait pas échouer le paiement).
 *
 * Les variantes historiques digiKUNTZ restent acceptées en secours
 * (`username`/`password` ≡ client_id/client_secret, `path` unique →
 * tokenUrl `${path}/token` + baseUrl `${path}`) pour ne pas casser les
 * gateways déjà provisionnés.
 *
 * Toutes les clés sensibles (PIN, secret, X-AUTH-TOKEN) restent en attributs
 * privés et ne sont jamais loggées.
 */
@Injectable()
export class OrangeCmService {
  private readonly logger = new Logger(OrangeCmService.name);
  private cachedToken: { value: string; expiresAt: number } | null = null;

  private _clientId = '';
  private _clientSecret = '';
  private _xAuthToken = '';
  private _channelUserMsisdn = '';
  private _pin = '';
  private _tokenUrl = '';
  private _apiBase = ''; // `${baseUrl}/omcoreapis/{version}`
  private _notifUrl = '';
  private _timeoutMs = 20_000;
  private _agent?: https.Agent;

  constructor(private readonly http: HttpService) {}

  /** Variantes min/maj acceptées ; le modèle « minibackend » (ORANGE_*) prime. */
  setCredentials(creds: Record<string, any>): void {
    const pick = (lower: string, upper: string) =>
      creds[lower] ?? creds[upper] ?? undefined;
    const set = (v: any, target: (value: string) => void, trim = true) => {
      if (typeof v === 'string' && v.trim()) target(trim ? v.trim() : v);
    };

    // Credentials OAuth2 — modèle minibackend prioritaire, secours historique.
    set(pick('clientId', 'ORANGE_CLIENT_ID'), (v) => (this._clientId = v));
    set(
      pick('clientSecret', 'ORANGE_CLIENT_SECRET'),
      (v) => (this._clientSecret = v),
    );
    // Secours : ancien modèle digiKUNTZ (username/password ≡ client_id/secret).
    set(pick('username', 'OM_API_USERNAME'), (v) => (this._clientId ||= v));
    set(pick('password', 'OM_API_PASSWORD'), (v) => (this._clientSecret ||= v));

    set(
      pick('xAuthToken', 'ORANGE_X_AUTH_TOKEN'),
      (v) => (this._xAuthToken = v),
    );
    set(
      pick('xAuthToken', 'OM_API_X_AUTH_TOKEN'),
      (v) => (this._xAuthToken ||= v),
    );
    set(
      pick('channelUserMsisdn', 'ORANGE_CHANNEL_USER_MSISDN'),
      (v) => (this._channelUserMsisdn = v),
    );
    set(
      pick('channelUserMsisdn', 'OM_API_CHANNELUSERMSISDN'),
      (v) => (this._channelUserMsisdn ||= v),
    );
    set(pick('pin', 'ORANGE_PIN'), (v) => (this._pin = v));
    set(pick('pin', 'OM_API_PIN'), (v) => (this._pin ||= v));

    // Endpoints — modèle minibackend prioritaire (domain token ≠ domain API).
    const explicitTokenUrl = pick('tokenUrl', 'ORANGE_TOKEN_URL');
    const explicitBaseUrl = pick('baseUrl', 'ORANGE_BASE_URL');
    const explicitVersion = pick('apiVersion', 'ORANGE_API_VERSION');
    const legacyPath = pick('path', 'OM_API_PATH');

    this._tokenUrl =
      (typeof explicitTokenUrl === 'string' && explicitTokenUrl.trim()
        ? explicitTokenUrl.trim()
        : '') ||
      (legacyPath ? `${legacyPath}/token` : '') ||
      'https://apistore.orange.cm/oauth2/token';

    const baseUrl =
      (typeof explicitBaseUrl === 'string' && explicitBaseUrl.trim()
        ? explicitBaseUrl.trim()
        : '') ||
      legacyPath ||
      '' ||
      'https://apistore-gateway.orange.cm';
    const apiVersion =
      (typeof explicitVersion === 'string' && explicitVersion.trim()
        ? explicitVersion.trim()
        : '') || '1.0.2';
    this._apiBase = `${baseUrl.replace(/\/+$/, '')}/omcoreapis/${apiVersion}`;

    set(pick('notifUrl', 'ORANGE_NOTIF_URL'), (v) => (this._notifUrl = v));

    const timeout = pick('timeoutMs', 'ORANGE_TIMEOUT_MS');
    const parsedTimeout = Number(timeout);
    this._timeoutMs =
      Number.isFinite(parsedTimeout) && parsedTimeout > 0
        ? parsedTimeout
        : 20_000;

    // Bundle CA TLS (jamais de désactivation de la vérification).
    this._agent = this.buildTlsAgent(creds);
  }

  /**
   * Construit un agent TLS avec le certificat intermédiaire DigiCert ajouté
   * aux racines par défaut (la chaîne d'`apistore.orange.cm` est incomplète).
   * Sources du CA, par priorité :
   *  1. contenu PEM (`caCert` / `ORANGE_CA_CERT`);
   *  2. fichier (`caCertPath` / `ORANGE_CA_CERT_PATH`);
   *  3. bundle DigiCert embarqué dans le projet (`certs/digicert-...pem`) —
   *     défaut, pour que la voie native fonctionne sans saisie admin du PEM.
   * Sans CA, `undefined` → TLS standard de Node, vérification toujours active.
   */
  private buildTlsAgent(creds: Record<string, any>): https.Agent | undefined {
    const pem =
      creds.caCert ??
      creds.ORANGE_CA_CERT ??
      creds.ORANGE_CA_CERT_PEM ??
      undefined;
    const path = creds.caCertPath ?? creds.ORANGE_CA_CERT_PATH ?? undefined;

    let caContents = '';
    try {
      if (typeof pem === 'string' && pem.trim()) {
        caContents = pem.trim();
      } else if (typeof path === 'string' && path.trim()) {
        caContents = fs.readFileSync(path.trim(), 'utf8');
      } else {
        // Cert intermédiaire DigiCert embarqué (voir §Chaîne TLS apistore).
        const bundle = [
          'certs/digicert-global-g2-tls-rsa-sha256-2020-ca1.pem',
          process.env.ORANGE_CA_CERT_PATH || '',
        ].find((p) => p && fs.existsSync(p));
        if (bundle) caContents = fs.readFileSync(bundle, 'utf8');
      }
    } catch (err: any) {
      this.logger.warn(
        `Orange CM: could not read CA cert (${(err as Error)?.message ?? err}) — falling back to Node default roots (TLS still verified).`,
      );
    }

    if (!caContents) return undefined;
    try {
      return new https.Agent({
        keepAlive: true,
        ca: [...tls.rootCertificates, caContents],
      });
    } catch {
      return undefined;
    }
  }

  private ensureCoreConfig(): void {
    if (
      !this._tokenUrl ||
      !this._apiBase ||
      !this._clientId ||
      !this._clientSecret ||
      !this._xAuthToken ||
      !this._channelUserMsisdn ||
      !this._pin
    ) {
      throw new HttpException(
        {
          message:
            'Missing Orange CM config. Required: ORANGE_CLIENT_ID, ORANGE_CLIENT_SECRET, ORANGE_X_AUTH_TOKEN, ORANGE_CHANNEL_USER_MSISDN, ORANGE_PIN',
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  /** Token OAuth2 `client_credentials`, mis en cache jusqu'à expiration. */
  async getAccessToken(): Promise<string> {
    this.ensureCoreConfig();
    const now = Date.now();
    if (this.cachedToken && this.cachedToken.expiresAt > now + 10_000) {
      return this.cachedToken.value;
    }

    const basicAuth = Buffer.from(
      `${this._clientId}:${this._clientSecret}`,
    ).toString('base64');

    let res;
    try {
      res = await firstValueFrom(
        this.http.request({
          url: this._tokenUrl,
          method: 'POST',
          headers: {
            Authorization: `Basic ${basicAuth}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          data: 'grant_type=client_credentials',
          timeout: this._timeoutMs,
          ...(this._agent ? { httpsAgent: this._agent } : {}),
        }),
      );
    } catch (error: any) {
      this.logger.error(
        'Orange CM token request failed',
        error?.response?.data || error?.message || error,
      );
      throw new HttpException(
        { message: 'Orange CM token request failed' },
        HttpStatus.BAD_GATEWAY,
      );
    }

    const token = res?.data?.access_token;
    const expiresIn = Number(res?.data?.expires_in || 3599);
    if (!token) {
      throw new HttpException(
        { message: 'Unable to get Orange CM access token', details: res?.data },
        HttpStatus.BAD_GATEWAY,
      );
    }
    this.cachedToken = { value: token, expiresAt: now + expiresIn * 1000 };
    return token;
  }

  private omHeaders(auth: string): Record<string, string> {
    return {
      Authorization: `Bearer ${auth}`,
      'X-AUTH-TOKEN': this._xAuthToken,
      'Content-Type': 'application/json',
    };
  }

  private requestOptions(config: Record<string, any>): Record<string, any> {
    return {
      ...config,
      timeout: this._timeoutMs,
      ...(this._agent ? { httpsAgent: this._agent } : {}),
    };
  }

  /** `mp/init` → fournit le `payToken` de la session de paiement. */
  async initPay(auth: string): Promise<{ payToken: string }> {
    try {
      const res = await firstValueFrom(
        this.http.request(
          this.requestOptions({
            url: `${this._apiBase}/mp/init`,
            method: 'POST',
            headers: this.omHeaders(auth),
          }),
        ),
      );
      const payToken = res?.data?.data?.payToken;
      if (!payToken) {
        throw new HttpException(
          { message: 'Orange CM mp/init did not return a payToken' },
          HttpStatus.BAD_GATEWAY,
        );
      }
      return { payToken };
    } catch (error: any) {
      this.logger.error(
        'Orange CM mp/init failed',
        error?.response?.data || error?.message || error,
      );
      throw new HttpException(
        { message: 'Orange CM payment failed to initialize' },
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  /**
   * `mp/pay` — déclenche le push de débit vers `subscriberMsisdn`.
   * Une réponse 2xx signifie que la requête de débit est partie (le statut
   * réel s'obtient via `getStatus`), PAS que le paiement est confirmé.
   */
  async pay(input: {
    payToken: string;
    subscriberMsisdn: string;
    amount: number;
    orderId: string;
    description: string;
    notifUrl: string;
  }): Promise<void> {
    try {
      await firstValueFrom(
        this.http.request(
          this.requestOptions({
            url: `${this._apiBase}/mp/pay`,
            method: 'POST',
            headers: this.omHeaders(await this.getAccessToken()),
            data: {
              notifUrl: input.notifUrl || this._notifUrl || undefined,
              channelUserMsisdn: this._channelUserMsisdn,
              amount: String(input.amount),
              subscriberMsisdn: input.subscriberMsisdn,
              pin: this._pin,
              // Orange exige `OrderId` ≤ 20 caractères : on tronque depuis la
              // FIN (portion unique : timestamp + aléa) pour rester unique et
              // stable (idempotence) sans casser la contrainte de format.
              orderId: String(input.orderId || '').slice(-20),
              description: String(input.description || '').slice(0, 200),
              payToken: input.payToken,
            },
          }),
        ),
      );
    } catch (error: any) {
      const data = error?.response?.data;
      // Erreur métier retournée par Orange (ex. fonds insuffisants) → 400.
      if (
        data &&
        typeof data === 'object' &&
        String(data?.data?.status || '').toUpperCase() === 'FAILED'
      ) {
        throw new HttpException(
          {
            message: String(
              data?.data?.message || 'Orange CM payment failed',
            ).slice(0, 300),
            details: data,
          },
          HttpStatus.BAD_REQUEST,
        );
      }
      this.logger.error(
        'Orange CM mp/pay failed',
        data || error?.message || error,
      );
      // 5xx/timeout : ambigu (le débit a pu partir) — propager tel quel.
      throw new HttpException(
        { message: 'Orange CM payment request failed', details: data },
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  /**
   * `mp/push/{payToken}` — notifie le téléphone du payeur (push USSD).
   * Appel systématique après chaque `/pay` (le débiter doit être notifié). Ses
   * échecs sont best-effort : ils ne font pas échouer le paiement — le statut
   * réel se résout via `paymentstatus` (polling) ou le callback.
   */
  async push(payToken: string): Promise<void> {
    try {
      await firstValueFrom(
        this.http.request(
          this.requestOptions({
            url: `${this._apiBase}/mp/push/${encodeURIComponent(payToken)}`,
            method: 'GET',
            headers: this.omHeaders(await this.getAccessToken()),
          }),
        ),
      );
    } catch (error: any) {
      this.logger.warn(
        'Orange CM mp/push failed',
        error?.response?.data || error?.message || error,
      );
    }
  }

  /** Statut réel d'un paiement Orange via `paymentstatus/{payToken}`. */
  async getStatus(payToken: string): Promise<{
    status: string;
    reason?: { code?: string; message?: string };
    data?: any;
  }> {
    try {
      const res = await firstValueFrom(
        this.http.request(
          this.requestOptions({
            url: `${this._apiBase}/mp/paymentstatus/${encodeURIComponent(payToken)}`,
            method: 'GET',
            headers: this.omHeaders(await this.getAccessToken()),
          }),
        ),
      );
      // Parsing tolérant : {data:{data:…}} | {data:…} | plat.
      const payload = res?.data ?? {};
      const inner = payload?.data ?? payload;
      return {
        status: String(inner?.status || payload?.status || '').toUpperCase(),
        reason: inner?.reason ?? payload?.reason ?? undefined,
        data: inner ?? payload,
      };
    } catch (error: any) {
      this.logger.error(
        'Orange CM paymentstatus failed',
        error?.response?.data || error?.message || error,
      );
      throw new HttpException(
        { message: 'Unable to query Orange CM payment status' },
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  /** Mapping des statuts natifs Orange vers le modèle local. */
  static mapStatusToLocal(
    status: string,
  ): 'pending' | 'successful' | 'failed' | 'cancelled' {
    const s = String(status || '').toUpperCase();
    if (s === 'SUCCESSFULL' || s === 'SUCCESS' || s === 'SUCCESSFUL') {
      return 'successful';
    }
    if (s === 'FAILED') return 'failed';
    if (s === 'CANCELLED' || s === 'CANCELED' || s === 'EXPIRED') {
      return 'cancelled';
    }
    return 'pending';
  }
}
