import { ForbiddenException } from '@nestjs/common';
import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Client de l'API partenaire EasyTransact.
 *
 * Périmètre : initiation de transaction (encaissement / décaissement),
 * consultation de statut, actualisation forcée de statut, lien de paiement
 * hébergé et vérification de signature HMAC des webhooks.
 *
 * Sécurité :
 *  - la clé API n'est jamais loggée ni renvoyée dans les erreurs ;
 *  - la signature HMAC est calculée sur le corps brut exact envoyé
 *    (`payload + timestamp`), jamais sur une re-sérialisation ;
 *  - la comparaison des signatures webhook est faite en temps constant.
 *
 * Les credentials sont fournis par la passerelle `easy_transact` configurée en
 * base (`Gateway.credentials`, déchiffrés par l'appelant) via `setCredentials`.
 * Chaque appel `setCredentials` remet l'état à zéro pour ne jamais réutiliser
 * les identifiants d'une autre passerelle.
 */

export type EasyTransactLocalStatus =
  | 'pending'
  | 'successful'
  | 'failed'
  | 'cancelled';

export interface EasyTransactInitiatePayload {
  /**
   * Chaîne décimale, comme dans l'appel partenaire de référence
   * (`"amount": "500"`). L'API partenaire attend ce format.
   */
  amount: string;
  currency_code: string;
  service_code: string;
  country_code: string;
  vendor_reference: string;
  sender_number?: string;
  receiver_number?: string;
  network_code?: string;
}

export interface EasyTransactInitiateResponse {
  status: string;
  vendorReference?: string;
  isFeesInclusive?: boolean;
  data: Record<string, any>;
  raw: unknown;
}

export interface EasyTransactStatusResponse {
  status: string;
  data: Record<string, any>;
  raw: unknown;
}

export interface EasyTransactCheckoutLinkPayload {
  vendor_reference: string;
  description: string;
  service_code: string;
  amount?: number;
  currency_code?: string;
  success_url?: string;
  cancel_url?: string;
  expires_at?: string;
}

export interface EasyTransactCheckoutLinkResponse {
  id?: string;
  status?: string;
  data: Record<string, any>;
  raw: unknown;
}

export const EASY_TRANSACT_DEFAULT_BASE_URL =
  'https://api.easy-transact.net';
export const EASY_TRANSACT_DEFAULT_COUNTRY_CODE = 'CM';
export const EASY_TRANSACT_DEFAULT_PAYIN_SERVICE_CODE = 'CASH_IN';
export const EASY_TRANSACT_DEFAULT_PAYOUT_SERVICE_CODE = 'CASH_OUT';
export const EASY_TRANSACT_DEFAULT_TIMEOUT_MS = 25_000;

/** Codes pays (ISO2) → indicatif téléphonique, pour normaliser les numéros. */
const EASY_TRANSACT_DIAL_CODES: Record<string, string> = {
  CM: '237',
  SN: '221',
  GA: '241',
  TD: '235',
  CG: '242',
  CF: '236',
  GQ: '240',
  CI: '225',
  BF: '226',
  ML: '223',
  GH: '233',
  NG: '234',
  UG: '256',
  RW: '250',
};

/**
 * Signature HMAC-SHA256 EasyTransact : `HMAC_SHA256(payload + timestamp, secret)`.
 *
 * @param {string} payload - Corps brut exact de la requête (ou chaîne vide pour un GET).
 * @param {string} timestamp - Timestamp (Unix, secondes) envoyé dans `X-Timestamp`.
 * @param {string} secret - Secret API ou secret webhook.
 * @returns {string} - Signature hexadécimale minuscule.
 */
export function computeEasyTransactSignature(
  payload: string,
  timestamp: string,
  secret: string,
): string {
  return createHmac('sha256', secret)
    .update(`${payload}${timestamp}`, 'utf8')
    .digest('hex');
}

/**
 * Vérifie une signature HMAC EasyTransact en temps constant.
 * Accepte un préfixe éventuel `sha256=` et une casse indifférente.
 */
export function verifyEasyTransactSignature(
  payload: string,
  timestamp: string | undefined,
  signature: string | undefined,
  secret: string | undefined,
): boolean {
  if (!secret || !timestamp || !signature) return false;
  const normalized = String(signature)
    .trim()
    .replace(/^sha256=/i, '')
    .toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) return false;

  const expected = computeEasyTransactSignature(payload, timestamp, secret);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(normalized, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Mappe un statut EasyTransact vers les statuts locaux de payin.
 *
 * Cycle de vie documenté : `INITIATED`, `PENDING`, `PROCESSING` (non
 * terminaux) ; `SUCCESS` (succès) ; `FAILED`, `TIMEOUT`, `REVERSED`,
 * `REFUNDED` (échec) ; `EXPIRED` (annulation). Un statut inconnu reste
 * `pending` : on ne clôture jamais un paiement sur une valeur non reconnue.
 */
export function mapEasyTransactStatusToLocal(
  status: unknown,
): EasyTransactLocalStatus {
  const value =
    typeof status === 'string' ? status.trim().toUpperCase() : '';
  if (value === 'SUCCESS') return 'successful';
  if (
    value === 'FAILED' ||
    value === 'TIMEOUT' ||
    value === 'REVERSED' ||
    value === 'REFUNDED'
  ) {
    return 'failed';
  }
  if (value === 'EXPIRED') return 'cancelled';
  return 'pending';
}

/**
 * Normalise un numéro pour l'API (chiffres uniquement, indicatif pays inclus).
 *
 * Les collectes EasyTransact attendent un numéro international (ex.
 * `237691224472`) ; l'appelant peut fournir un numéro national ou déjà
 * préfixé, avec `00` ou `+`.
 */
export function normalizeEasyTransactMsisdn(
  phone: string,
  countryCode: string,
): string {
  const digits = String(phone || '').replace(/\D/g, '').replace(/^00/, '');
  const country = String(countryCode || '').trim().toUpperCase();
  const dialCode = EASY_TRANSACT_DIAL_CODES[country] || '';
  if (!digits) return '';
  if (!dialCode) return digits;
  if (digits.startsWith(dialCode)) return digits;
  return `${dialCode}${digits}`;
}

function readString(
  creds: Record<string, any>,
  keys: string[],
): string {
  for (const key of keys) {
    const value = creds?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function unwrapEnvelope(raw: unknown): Record<string, any> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, any>;
    if (typeof obj.status === 'string' && obj.status.trim()) return obj;
    const nested = obj.data;
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      return nested as Record<string, any>;
    }
    return obj;
  }
  return {};
}

@Injectable()
export class EasyTransactService {
  private readonly logger = new Logger(EasyTransactService.name);

  private _apiKey = '';
  private _apiSecret = '';
  private _webhookSecret = '';
  private _baseUrl = EASY_TRANSACT_DEFAULT_BASE_URL;
  private _checkoutBaseUrl = '';
  private _countryCode = EASY_TRANSACT_DEFAULT_COUNTRY_CODE;
  private _payinServiceCode = EASY_TRANSACT_DEFAULT_PAYIN_SERVICE_CODE;
  private _payoutServiceCode = EASY_TRANSACT_DEFAULT_PAYOUT_SERVICE_CODE;
  private _timeoutMs = EASY_TRANSACT_DEFAULT_TIMEOUT_MS;

  constructor(private readonly http: HttpService) {}

  /**
   * Charge les credentials d'une passerelle EasyTransact. Réinitialise l'état
   * auparavant détenu pour ne jamais mélanger deux comptes partenaires.
   */
  setCredentials(creds: Record<string, any>): void {
    const c = creds && typeof creds === 'object' ? creds : {};

    this._apiKey = readString(c, [
      'EASY_TRANSACT_API_KEY',
      'apiKey',
      'api_key',
    ]);
    this._apiSecret = readString(c, [
      'EASY_TRANSACT_API_SECRET',
      'apiSecret',
      'api_secret',
    ]);
    this._webhookSecret = readString(c, [
      'EASY_TRANSACT_WEBHOOK_SECRET',
      'webhookSecret',
      'webhook_secret',
    ]);

    const baseUrl = readString(c, ['EASY_TRANSACT_BASE_URL', 'baseUrl']);
    this._baseUrl = (baseUrl || EASY_TRANSACT_DEFAULT_BASE_URL).replace(
      /\/+$/,
      '',
    );
    this._checkoutBaseUrl = readString(c, [
      'EASY_TRANSACT_CHECKOUT_BASE_URL',
      'checkoutBaseUrl',
    ]).replace(/\/+$/, '');

    const country = readString(c, [
      'EASY_TRANSACT_COUNTRY_CODE',
      'countryCode',
    ]).toUpperCase();
    this._countryCode = /^[A-Z]{2}$/.test(country)
      ? country
      : EASY_TRANSACT_DEFAULT_COUNTRY_CODE;

    this._payinServiceCode =
      readString(c, [
        'EASY_TRANSACT_SERVICE_CODE_PAYIN',
        'serviceCodePayin',
      ]).toUpperCase() || EASY_TRANSACT_DEFAULT_PAYIN_SERVICE_CODE;
    this._payoutServiceCode =
      readString(c, [
        'EASY_TRANSACT_SERVICE_CODE_PAYOUT',
        'serviceCodePayout',
      ]).toUpperCase() || EASY_TRANSACT_DEFAULT_PAYOUT_SERVICE_CODE;

    const timeout = Number(
      readString(c, ['EASY_TRANSACT_TIMEOUT_MS', 'timeoutMs']),
    );
    this._timeoutMs =
      Number.isFinite(timeout) && timeout > 0
        ? timeout
        : EASY_TRANSACT_DEFAULT_TIMEOUT_MS;
  }

  isConfigured(): boolean {
    return Boolean(this._apiKey);
  }

  hasSigningSecret(): boolean {
    return Boolean(this._apiSecret);
  }

  hasWebhookSecret(): boolean {
    return Boolean(this._webhookSecret || this._apiSecret);
  }

  getCountryCode(): string {
    return this._countryCode;
  }

  getPayinServiceCode(): string {
    return this._payinServiceCode;
  }

  getPayoutServiceCode(): string {
    return this._payoutServiceCode;
  }

  getCheckoutBaseUrl(): string {
    return this._checkoutBaseUrl;
  }

  /** Construit l'URL de checkout hébergé à partir de l'id retourné par l'API. */
  buildCheckoutUrl(checkoutId: string): string {
    if (!this._checkoutBaseUrl || !checkoutId) return '';
    return `${this._checkoutBaseUrl}/${encodeURIComponent(checkoutId)}`;
  }

  /**
   * Initie une transaction (`POST /api/v1/partner/transactions/initiate`).
   *
   * Un 4xx (hors 401/403) est un refus **pré-charge** : aucune somme n'est en
   * vol, l'appelant peut donc replier ou clôturer le payin. Un 401/403 est une
   * erreur de configuration (clé/secret) qui ne doit pas déclencher un repli
   * silencieux vers un autre prestataire. Un 5xx, un 408/425, un timeout ou une
   * coupure réseau est **ambigu** : le payin doit rester `pending` et être
   * réconcilié via le statut / le webhook.
   */
  async initiateTransaction(
    payload: EasyTransactInitiatePayload,
  ): Promise<EasyTransactInitiateResponse> {
    const raw = await this.request<unknown>(
      'POST',
      '/api/v1/partner/transactions/initiate',
      payload,
    );
    const data = unwrapEnvelope(raw);
    return {
      status: String(data.status || ''),
      vendorReference:
        typeof data.vendor_reference === 'string'
          ? data.vendor_reference
          : undefined,
      isFeesInclusive:
        typeof data.is_fees_inclusive === 'boolean'
          ? data.is_fees_inclusive
          : undefined,
      data,
      raw,
    };
  }

  /**
   * Consulte le statut d'une transaction
   * (`GET /api/v1/partner/transactions/status?vendor_reference=...`).
   */
  async getTransactionStatus(
    vendorReference: string,
  ): Promise<EasyTransactStatusResponse> {
    const reference = String(vendorReference || '').trim();
    if (!reference) {
      throw new HttpException(
        {
          message: 'EasyTransact status requires a vendor_reference',
          code: 'EASY_TRANSACT_MISSING_REFERENCE',
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const raw = await this.request<unknown>(
      'GET',
      `/api/v1/partner/transactions/status?vendor_reference=${encodeURIComponent(reference)}`,
    );
    const data = unwrapEnvelope(raw);
    return {
      status: String(data.status || ''),
      data,
      raw,
    };
  }

  /** Actualisation forcée du statut (`POST /status-refresh`, quota 5/min). */
  async refreshTransactionStatus(
    vendorReference: string,
  ): Promise<EasyTransactStatusResponse> {
    const reference = String(vendorReference || '').trim();
    if (!reference) {
      throw new HttpException(
        {
          message: 'EasyTransact status-refresh requires a vendor_reference',
          code: 'EASY_TRANSACT_MISSING_REFERENCE',
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const raw = await this.request<unknown>(
      'POST',
      '/api/v1/partner/transactions/status-refresh',
      { vendor_reference: reference },
    );
    const data = unwrapEnvelope(raw);
    return {
      status: String(data.status || ''),
      data,
      raw,
    };
  }

  /**
   * Crée un lien de paiement hébergé (`POST /transactions/checkout-link`).
   * L'URL publique est construite par l'appelant avec `buildCheckoutUrl(id)`.
   */
  async createCheckoutLink(
    payload: EasyTransactCheckoutLinkPayload,
  ): Promise<EasyTransactCheckoutLinkResponse> {
    const raw = await this.request<unknown>(
      'POST',
      '/api/v1/partner/transactions/checkout-link',
      payload,
    );
    const data = unwrapEnvelope(raw);
    return {
      id: typeof data.id === 'string' ? data.id : undefined,
      status: typeof data.status === 'string' ? data.status : undefined,
      data,
      raw,
    };
  }

  /**
   * Vérifie la signature d'un webhook avec le secret webhook (ou, en repli,
   * le secret API actif), conformément à la documentation EasyTransact.
   */
  verifyWebhookSignature(
    rawBody: string,
    timestamp: string | undefined,
    signature: string | undefined,
  ): boolean {
    const secret = this._webhookSecret || this._apiSecret;
    return verifyEasyTransactSignature(
      rawBody,
      timestamp,
      signature,
      secret,
    );
  }

  private ensureApiKey(): void {
    if (!this._apiKey) {
      throw new HttpException(
        {
          message:
            'EasyTransact gateway is not configured (missing EASY_TRANSACT_API_KEY)',
          code: 'EASY_TRANSACT_NOT_CONFIGURED',
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  private buildHeaders(
    bodyString: string,
    hasBody: boolean,
  ): Record<string, string> {
    const headers: Record<string, string> = {
      'X-API-KEY': this._apiKey,
      Accept: 'application/json',
    };
    if (hasBody) headers['Content-Type'] = 'application/json';
    if (this._apiSecret) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      headers['X-Timestamp'] = timestamp;
      headers['X-Signature'] = computeEasyTransactSignature(
        bodyString,
        timestamp,
        this._apiSecret,
      );
    }
    return headers;
  }

  
  /**
   * Récupère le solde de la portefeuille partenaire EasyTransact.
   *
   * Appelle `GET /api/v1/partner/wallets/balance`.
   *
   * Format de réponse attendu :
   *   {"XAF":{"total":"527.0000","balance":"527.0000"}}
   * ou { "XAF": { "total": "...", "balance": "..." }, "NGN": { ... } }
   *
   * @returns {Record<string, {total: string, balance: string}>} mappe devise → total/balance
   * @throws {HttpException} si la passerelle n'est pas configurée
   */
  async getWalletBalance(): Promise<Record<string, {total: string, balance: string}>> {
    if (!this._apiKey) {
      throw new HttpException(
        {
          message: 'EasyTransact gateway is not configured (missing EASY_TRANSACT_API_KEY)',
          code: 'EASY_TRANSACT_NOT_CONFIGURED',
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const url = `${this._baseUrl}/api/v1/partner/wallets/balance`;
    try {
      const response = await firstValueFrom(
        this.http.get<Record<string, Record<string, string>>>(
          url,
          {
            headers: {
              'X-API-KEY': this._apiKey,
              Accept: 'application/json',
            },
          },
        ),
      );
      // Normaliser les clés en majuscules et s'assurer que chaque devise a
      // des champs total/balance chaîne de caractères.
      const normalized: Record<string, {total: string, balance: string}> = {};
      const payload = response?.data ?? response;
      for (const [currency, data] of Object.entries(payload || {})) {
        const c = String(currency).toUpperCase();
        if (typeof data === 'object' && data !== null) {
          normalized[c] = {
            total: String(data.total || data.Total || '0'),
            balance: String(data.balance || data.Balance || '0'),
          };
        }
      }
      return normalized;
    } catch (error: unknown) {
      throw this.toHttpException(error, 'GET', '/api/v1/partner/wallets/balance');
    }
  }
private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<T> {
    this.ensureApiKey();
    const hasBody = body !== undefined;
    // Le corps signé doit être EXACTEMENT celui envoyé sur le fil : on
    // sérialise une seule fois et on transmet la chaîne telle quelle.
    const bodyString = hasBody ? JSON.stringify(body) : '';
    const url = `${this._baseUrl}${path}`;

    try {
      const response = await firstValueFrom(
        this.http.request<T>({
          url,
          method,
          data: hasBody ? bodyString : undefined,
          headers: this.buildHeaders(bodyString, hasBody),
          timeout: this._timeoutMs,
        }),
      );
      return response.data;
    } catch (error: unknown) {
      throw this.toHttpException(error, method, path);
    }
  }

  private toHttpException(
    error: unknown,
    method: 'GET' | 'POST',
    path: string,
  ): HttpException {
    const axiosError = error as {
      response?: { status?: number; data?: Record<string, any> };
      code?: string;
      message?: string;
    };
    const status = axiosError?.response?.status;
    const upstream = axiosError?.response?.data;
    const upstreamCode =
      typeof upstream?.code === 'string' ? upstream.code : undefined;

    // `detail` est généralement une chaîne, mais certaines validations amont
    // renvoient un tableau d'objets (`[{ msg: '...' }]`) ou un objet. Sans
    // extraction, le message devenait générique et masquait la cause réelle.
    const rawDetail = upstream?.detail;
    let upstreamDetail: string | undefined;
    if (typeof rawDetail === 'string' && rawDetail.trim()) {
      upstreamDetail = rawDetail.trim();
    } else if (Array.isArray(rawDetail)) {
      upstreamDetail =
        rawDetail
          .map((item) =>
            typeof item === 'string'
              ? item
              : typeof item?.msg === 'string'
                ? item.msg
                : typeof item?.message === 'string'
                  ? item.message
                  : '',
          )
          .filter(Boolean)
          .slice(0, 3)
          .join('; ') || undefined;
    } else if (rawDetail && typeof rawDetail === 'object') {
      const nestedMessage =
        typeof rawDetail.message === 'string' ? rawDetail.message : '';
      upstreamDetail = nestedMessage.trim() || undefined;
    }
    if (!upstreamDetail && typeof upstream?.message === 'string') {
      upstreamDetail = upstream.message.trim() || undefined;
    }

    // Une erreur d'autorisation / de liste blanche IP peut arriver avec un
    // statut 4xx autre que 401/403 selon la couche amont. Elle reste une erreur
    // de configuration : ne jamais la traiter comme un rejet métier pré-charge
    // (sinon le paiement basculerait à tort vers un autre prestataire).
    const authRelated =
      /whitelist|unauthori[sz]ed|invalid\s+api[\s_-]*key|authentication/i.test(
        `${upstreamDetail ?? ''} ${upstreamCode ?? ''}`,
      );

    const errorCode = axiosError?.code;

    // Erreur de configuration / autorisation : pas un rejet métier, aucun repli.
    if (status === 401 || status === 403 || authRelated) {
      this.logger.warn(
        `EasyTransact ${method} ${path} authentication failed (status=${status}, code=${upstreamCode ?? 'none'})`,
      );
      throw new HttpException(
        {
          message:
            upstreamDetail ||
            'EasyTransact authentication failed (invalid API key or unauthorized IP)',
          code: 'EASY_TRANSACT_AUTH_FAILED',
          details: { status, upstreamCode: upstreamCode ?? null },
        },
        HttpStatus.BAD_GATEWAY,
      );
    }

    // 5xx, timeout, coupure réseau, 408/425 : résultat ambigu → ne jamais
    // conclure que rien n'a été débité.
    const ambiguous =
      status === undefined ||
      status >= 500 ||
      status === 408 ||
      status === 425;
    if (ambiguous) {
      this.logger.warn(
        `EasyTransact ${method} ${path} ambiguous failure (status=${status ?? 'network'}, code=${upstreamCode ?? errorCode ?? 'unknown'})`,
      );
      throw new HttpException(
        {
          message:
            'EasyTransact request outcome is unknown; the payment will be reconciled',
          code: 'EASY_TRANSACT_AMBIGUOUS',
          details: {
            status: status ?? null,
            upstreamCode: upstreamCode ?? errorCode ?? null,
          },
        },
        HttpStatus.BAD_GATEWAY,
      );
    }

    // 4xx restant : refus explicite avant tout mouvement d'argent.
    this.logger.warn(
      `EasyTransact ${method} ${path} rejected (status=${status}, code=${upstreamCode ?? 'unknown'})`,
    );
    throw new HttpException(
      {
        message: upstreamDetail || 'EasyTransact rejected the request',
        code: 'EASY_TRANSACT_PRE_CHARGE_FAILED',
        details: { status, upstreamCode: upstreamCode ?? null },
      },
      HttpStatus.BAD_REQUEST,
    );
  }
}
