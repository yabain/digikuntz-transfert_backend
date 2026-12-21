/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-argument */
import { NotFoundException } from '@nestjs/common';
import type mongoose from 'mongoose';
import { Gateway } from 'src/gateway/gateway.schema';
import { CryptService } from 'src/dev/crypt.service';
import { EasyTransactService } from './easy-transact.service';

export interface EasyTransactGatewayResolution {
  gateway: any;
  credentials: Record<string, any>;
}

export interface LoadEasyTransactGatewayParams {
  gatewayModel: mongoose.Model<Gateway>;
  cryptService: CryptService;
  easyTransactService: EasyTransactService;
  currency: string;
  gatewayId?: string;
}

/**
 * Charge une passerelle EasyTransact (par id si fourni, sinon active pour la
 * devise), déchiffre ses credentials et les injecte dans le client HTTP.
 *
 * Utilisé par les services de payin et de payout : centraliser cette logique
 * garantit que les deux flux lisent exactement les mêmes credentials et ne
 * mélangent jamais deux comptes partenaires dans le client partagé.
 */
export async function loadEasyTransactGateway(
  params: LoadEasyTransactGatewayParams,
): Promise<EasyTransactGatewayResolution> {
  const { gatewayModel, cryptService, easyTransactService, gatewayId } = params;
  const normalizedCurrency = String(params.currency || '')
    .trim()
    .toUpperCase();
  let gateway: any = null;

  if (gatewayId && /^[a-f0-9]{24}$/i.test(gatewayId)) {
    gateway = await gatewayModel.findById(gatewayId).exec();
    if (gateway && gateway.type !== 'easy_transact') {
      gateway = null;
    }
  }
  if (!gateway) {
    const filter: Record<string, any> = {
      type: 'easy_transact',
      isActive: true,
    };
    if (normalizedCurrency) filter.currency = normalizedCurrency;
    gateway = await gatewayModel.findOne(filter).exec();
  }
  if (!gateway) {
    throw new NotFoundException(
      `No active easy_transact gateway found for ${normalizedCurrency || 'unknown currency'}`,
    );
  }

  let credentials: Record<string, any> = {};
  try {
    const decrypted = cryptService.decryptWithPassphrase(gateway.credentials);
    const parsed = JSON.parse(decrypted);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      credentials = parsed;
    }
  } catch {
    credentials = {};
  }

  easyTransactService.setCredentials(credentials);
  return { gateway, credentials };
}
