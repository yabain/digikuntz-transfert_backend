import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Gateway } from './gateway.schema';
import { CreateGatewayDto } from './create-gateway.dto';
import { UpdateGatewayDto } from './update-gateway.dto';
import { CryptService } from '../dev/crypt.service';

/**
 * Vue publique d'une passerelle renvoyée par l'API.
 *
 * Les credentials déchiffrés ne quittent JAMAIS le serveur : même un
 * administrateur ne reçoit que la liste des clés configurées
 * (`configuredCredentialKeys`) et un booléen `hasCredentials`. Sans cela, un
 * simple `console.log` côté navigateur (ou une extension, un XSS) exposait les
 * clés API et secrets webhook en clair.
 */
export interface SanitizedGateway {
  _id: any;
  name: string;
  description: string;
  imageUrl: string;
  type: string;
  currency: string;
  isActive: boolean;
  providerCommission: number;
  createdAt?: any;
  updatedAt?: any;
  hasCredentials: boolean;
  configuredCredentialKeys: string[];
}

@Injectable()
export class GatewayService {
  constructor(
    @InjectModel(Gateway.name) private gatewayModel: Model<Gateway>,
    private cryptService: CryptService,
  ) {}

  async create(dto: CreateGatewayDto): Promise<SanitizedGateway> {
    const encrypted = this.cryptService.encryptWithPassphrase(
      JSON.stringify(dto.credentials ?? {}),
    );
    const created = new this.gatewayModel({
      ...dto,
      credentials: encrypted,
    });
    const saved = await created.save();
    return this.sanitize(saved);
  }

  async findAll(): Promise<SanitizedGateway[]> {
    const gateways = await this.gatewayModel.find().sort({ createdAt: -1 }).exec();
    return gateways.map((g) => this.sanitize(g));
  }

  async findById(id: string): Promise<SanitizedGateway> {
    const gateway = await this.gatewayModel.findById(id).exec();
    if (!gateway) throw new NotFoundException('Gateway not found');
    return this.sanitize(gateway);
  }

  /**
   * Met à jour une passerelle.
   *
   * Les credentials sont FUSIONNÉS avec l'existant : le formulaire admin ne
   * connaît plus les valeurs secrètes et n'envoie donc que les champs
   * nouvellement saisis. Une clé absente du corps (ou envoyée vide) conserve sa
   * valeur ; `null` supprime explicitement la clé. Si le type de passerelle
   * change, les anciens credentials (propres à l'ancien type) sont remplacés.
   */
  async update(id: string, dto: UpdateGatewayDto): Promise<SanitizedGateway> {
    const existing = await this.gatewayModel.findById(id).exec();
    if (!existing) throw new NotFoundException('Gateway not found');

    const updateData: any = { ...dto };
    const typeChanged = dto.type !== undefined && dto.type !== existing.type;
    const incoming = dto.credentials;

    if (incoming !== undefined || typeChanged) {
      const base = typeChanged ? {} : this.decryptCredentials(existing);
      const merged: Record<string, string> = { ...base };

      if (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {
        for (const [key, value] of Object.entries(incoming)) {
          if (value === null) {
            delete merged[key];
            continue;
          }
          if (typeof value === 'string') {
            if (value.trim() === '') continue;
            merged[key] = value;
            continue;
          }
          if (typeof value === 'number' || typeof value === 'boolean') {
            merged[key] = String(value);
          }
        }
      }

      updateData.credentials = this.cryptService.encryptWithPassphrase(
        JSON.stringify(merged),
      );
    }

    const updated = await this.gatewayModel
      .findByIdAndUpdate(id, { $set: updateData }, { new: true })
      .exec();
    if (!updated) throw new NotFoundException('Gateway not found');
    return this.sanitize(updated);
  }

  async remove(id: string): Promise<void> {
    const result = await this.gatewayModel.findByIdAndDelete(id).exec();
    if (!result) throw new NotFoundException('Gateway not found');
  }

  /**
   * Déchiffre les credentials pour usage interne uniquement.
   * En cas d'échec (clé `CRYPT_KEY` changée, donnée corrompue), renvoie `{}`.
   */
  private decryptCredentials(gateway: Gateway): Record<string, string> {
    const doc: any = gateway.toObject ? gateway.toObject() : { ...gateway };
    try {
      const decrypted = this.cryptService.decryptWithPassphrase(doc.credentials);
      const parsed = JSON.parse(decrypted);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      return parsed as Record<string, string>;
    } catch {
      return {};
    }
  }

  /**
   * Projette un document passerelle sans jamais exposer les valeurs secrètes.
   * Seuls le nom des clés configurées et leur présence sont divulgués.
   */
  private sanitize(gateway: Gateway): SanitizedGateway {
    const doc: any = gateway.toObject ? gateway.toObject() : { ...gateway };
    const credentials = this.decryptCredentials(gateway);
    const configuredCredentialKeys = Object.keys(credentials).filter((key) => {
      const value = credentials[key];
      return (
        value !== null &&
        value !== undefined &&
        String(value).trim().length > 0
      );
    });

    return {
      _id: doc._id,
      name: doc.name,
      description: doc.description,
      imageUrl: doc.imageUrl,
      type: doc.type,
      currency: doc.currency,
      isActive: doc.isActive,
      providerCommission: doc.providerCommission,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      hasCredentials: configuredCredentialKeys.length > 0,
      configuredCredentialKeys,
    };
  }
}
