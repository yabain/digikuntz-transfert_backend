/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { System } from './system.schema';
import * as mongoose from 'mongoose';
import { CryptService } from 'src/dev/crypt.service';

@Injectable()
export class SystemService {
  constructor(
    @InjectModel(System.name)
    private systemModel: mongoose.Model<System>,
    private cryptService: CryptService,
  ) { }

  /**
   * Champs de configuration qui ne doivent jamais sortir par les endpoints
   * publics `/system` et `/system/systemData`.
   *
   * - `paymentGatwayAPIKey` : ancienne clé API de paiement (si renseignée).
   * - `encryptedGoogleClientId` : exposé uniquement via
   *   `/system/security/public` pour la page de connexion.
   */
  private static readonly PUBLIC_EXCLUDED_FIELDS =
    '-paymentGatwayAPIKey -encryptedGoogleClientId';

  /**
   * Retrieve system data (projection publique, sans champs sensibles).
   * @returns A promise that resolves to the system data.
   */
  async getData(): Promise<any> {
    return await this.systemModel
      .find()
      .select(SystemService.PUBLIC_EXCLUDED_FIELDS)
      .lean();
  }

  async import(): Promise<any> {
    const systemData = {
      defaultLang: 'en',
      appVersion: '1.2.0',
      invoiceTaxes: 5,
      whatsappNotificationsEnabled: true,
      emailNotificationsEnabled: true,
      paymentGatwayAPIKey: '',
      racineLink: 'https://payments.digikuntz.com',
    };
    try {
      const res = await this.systemModel.create(systemData);
      return res;
    } catch (error: any) {
      throw new ConflictException(error);
    }
  }

  async getSystemData(): Promise<any> {
    const res = await this.systemModel.findOne();
    return res;
  }

  async updateData(systemData: any): Promise<any> {

    const allowedFields = [
      'defaultLang',
      'appVersion',
      'appName',
      'appLogoUrl',
      'invoiceTaxes',
      'transferTaxes',
      'niu',
      'rccm',
      'companyName',
      'companyPhone1',
      'companyPhone2',
      'defaultCurrency',
      'companyEmail',
      'companyWhatsapp',
      'whatsappNotificationsEnabled',
      'emailNotificationsEnabled',
      'addressLine1',
      'addressLine2',
      'paymentGatwayAPIKey',
      'racineLink',
      'facebook',
      'website',
      'linkedIn',
      'instagram',
      'twitter',
      'transactionLimits',
    ];

    const patchData = Object.fromEntries(
      Object.entries(systemData || {}).filter(([key]) =>
        allowedFields.includes(key),
      ),
    );

    // Ne jamais effacer une clé API déjà enregistrée avec un champ laissé vide
    // (l'interface ne reçoit plus la valeur, elle ne peut donc renvoyer que '').
    if (!patchData.paymentGatwayAPIKey) {
      delete patchData.paymentGatwayAPIKey;
    }

    if (Object.keys(patchData).length === 0) {
      throw new NotFoundException('No valid settings fields provided');
    }

    try {
      const data = await this.systemModel
        .findOneAndUpdate(
          {},
          { $set: patchData, $setOnInsert: {} },
          {
            new: true,
            upsert: true,
            setDefaultsOnInsert: true,
            runValidators: true,
          },
        )
        .lean();

      if (!data) {
        throw new NotFoundException('User settings not found');
      }

      // Défense en profondeur : même pour un admin, ne pas renvoyer les
      // champs sensibles dans la réponse de mise à jour.
      const safeData: Record<string, any> = { ...(data as any) };
      delete safeData.paymentGatwayAPIKey;
      delete safeData.encryptedGoogleClientId;
      return safeData;
    } catch (error: any) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      if (error?.code === 11000) {
        throw new ConflictException('Duplicate key error while updating settings');
      }
      throw new ConflictException(error?.message || 'Error updating settings');
    }
  }

  // ===== Direct-charge par devise + opérateur =====

  /**
   * Retourne les méthodes de paiement par défaut du direct-charge, par
   * (devise, opérateur). L'opérateur est dérivé du numéro du payeur (ex.
   * ORANGEMONEY, MTN). Le consommateur charge ensuite la PaymentMethod pour
   * connaître le `gatewayId.type` (flutterwave | orange_cm | mtn_cm).
   */
  async getDirectChargePayinMethods(): Promise<
    { currency: string; operator: string; paymentMethodId: any }[]
  > {
    const sys = await this.systemModel.findOne().lean();
    const rows = sys?.directChargePayinMethods ?? [];
    return rows.map((r: any) => ({
      currency: r.currency,
      operator: r.operator ?? '',
      paymentMethodId: r.paymentMethodId,
    }));
  }

  /**
   * Remplace la table (devise, opérateur) → méthode par défaut du direct-charge
   * (le champ `directChargePayinMethods`). L'opérateur est normalisé en
   * MAJUSCULES ; une seule entrée par paire (devise, opérateur) : la dernière
   * l'emporte.
   */
  async updateDirectChargePayinMethods(
    rows: { currency: string; operator: string; paymentMethodId: string }[],
  ): Promise<{ currency: string; operator: string; paymentMethodId: string }[]> {
    const normalized = (rows || [])
      .map((r) => ({
        currency: String(r.currency || '').trim().toUpperCase(),
        operator: String(r.operator || '').trim().toUpperCase(),
        paymentMethodId: String(r.paymentMethodId || ''),
      }))
      .filter(
        (r) =>
          r.operator &&
          r.paymentMethodId &&
          /^[A-Za-z0-9]{24}$/.test(r.paymentMethodId),
      );

    // Une seule entrée par paire (devise, opérateur) : la dernière l'emporte.
    const byKey = new Map<string, { currency: string; operator: string; paymentMethodId: string }>();
    for (const r of normalized) {
      const key = `${r.currency}:${r.operator}`;
      byKey.set(key, r);
    }

    const clean: { currency: string; operator: string; paymentMethodId: string }[] = [];
    for (const r of byKey.values()) {
      if (/^[A-Z]{3}$/.test(r.currency) && /^[A-Z0-9_]{2,24}$/.test(r.operator)) {
        clean.push(r);
      }
    }

    await this.systemModel.findOneAndUpdate(
      {},
      { $set: { directChargePayinMethods: clean } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );

    return clean;
  }

  // ===== Security settings =====
  async getSecuritySettings(): Promise<any> {
    const res = await this.systemModel.findOne().lean();
    if (!res) return this.getDefaultSecuritySettings();
    return {
      twoFactorEnabled: res.twoFactorEnabled ?? true,
      googleLoginEnabled: res.googleLoginEnabled ?? true,
      hasGoogleClientId: !!res.encryptedGoogleClientId,
    };
  }

  async getSecuritySettingsWithKey(): Promise<any> {
    const res = await this.systemModel.findOne().lean();
    if (!res) return this.getDefaultSecuritySettingsWithKey();
    let googleClientId = '';
    if (res.encryptedGoogleClientId) {
      try {
        googleClientId = this.cryptService.decryptWithPassphrase(
          res.encryptedGoogleClientId,
        );
      } catch {
        googleClientId = '';
      }
    }
    return {
      twoFactorEnabled: res.twoFactorEnabled ?? true,
      googleLoginEnabled: res.googleLoginEnabled ?? true,
      googleClientId,
    };
  }

  async getPublicSecuritySettings(): Promise<any> {
    const res = await this.systemModel.findOne().lean();
    if (!res) return this.getDefaultSecuritySettings();
    let googleClientId = '';
    if (res.encryptedGoogleClientId) {
      try {
        googleClientId = this.cryptService.decryptWithPassphrase(
          res.encryptedGoogleClientId,
        );
      } catch {
        googleClientId = '';
      }
    }
    return {
      twoFactorEnabled: res.twoFactorEnabled ?? true,
      googleLoginEnabled: res.googleLoginEnabled ?? true,
      // Le Client ID OAuth Google est public (présent dans le navigateur) :
      // on le renvoie en clair pour que le front n'ait plus besoin de la clé
      // de chiffrement serveur. `encryptedGoogleClientId` reste exposé pour
      // compatibilité avec les anciens bundles front.
      googleClientId,
      encryptedGoogleClientId: res.encryptedGoogleClientId || '',
    };
  }

  private getDefaultSecuritySettings(): any {
    return {
      twoFactorEnabled: true,
      googleLoginEnabled: true,
      hasGoogleClientId: false,
      googleClientId: '',
    };
  }

  private getDefaultSecuritySettingsWithKey(): any {
    return {
      twoFactorEnabled: true,
      googleLoginEnabled: true,
      googleClientId: '',
    };
  }

  async updateSecuritySettings(data: {
    twoFactorEnabled?: boolean;
    googleLoginEnabled?: boolean;
    googleClientId?: string;
  }): Promise<any> {
    const patchData: any = {};

    if (data.twoFactorEnabled !== undefined) {
      patchData.twoFactorEnabled = data.twoFactorEnabled;
    }
    if (data.googleLoginEnabled !== undefined) {
      patchData.googleLoginEnabled = data.googleLoginEnabled;
    }
    if (data.googleClientId !== undefined && data.googleClientId.trim() !== '') {
      patchData.encryptedGoogleClientId = this.cryptService.encryptWithPassphrase(
        data.googleClientId.trim(),
      );
    }

    if (Object.keys(patchData).length === 0) {
      throw new NotFoundException('No valid security settings provided');
    }

    try {
      const data = await this.systemModel
        .findOneAndUpdate(
          {},
          { $set: patchData, $setOnInsert: {} },
          {
            new: true,
            upsert: true,
            setDefaultsOnInsert: true,
            runValidators: true,
          },
        )
        .lean();

      if (!data) {
        throw new NotFoundException('System settings not found');
      }

      return {
        twoFactorEnabled: data.twoFactorEnabled ?? true,
        googleLoginEnabled: data.googleLoginEnabled ?? true,
        hasGoogleClientId: !!data.encryptedGoogleClientId,
      };
    } catch (error: any) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      if (error?.code === 11000) {
        throw new ConflictException('Duplicate key error while updating settings');
      }
      throw new ConflictException(error?.message || 'Error updating security settings');
    }
  }
}
