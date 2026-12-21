/* eslint-disable prettier/prettier */
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Transaction } from '../transaction/transaction.schema';
import mongoose from 'mongoose';
import { Document } from 'mongoose';
import { HydratedDocument } from 'mongoose';
import { User } from 'src/user/user.schema';

export type PayoutDocument = HydratedDocument<Payout>;

export enum PayoutProvider {
  FLUTTERWAVE = 'flutterwave',
  PAYSTACK = 'paystack',
  MPESA = 'mpesa',
  EASY_TRANSACT = 'easy_transact',
}

export enum PayoutStatus {
  INITIATED = 'INITIATED' ,
  NEW = 'PENDING',
  PROCESSING = 'PENDING',
  SUCCESSFUL = 'SUCCESSFUL',
  FAILED = 'FAILED',
}

@Schema({ timestamps: true })
export class Payout extends Document  {
  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'Transaction' })
  transactionId: Transaction;

  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'User' })
  userId: User;

  @Prop({ default: 'INITIATED' })
  status: PayoutStatus;

  @Prop({ required: true, unique: true })
  reference: string;

  @Prop({ required: true })
  type: 'bank' | 'mobile_money' | 'wallet';

  @Prop({ required: true })
  amount: number;

  @Prop({ required: true })
  sourceCurrency: string;

  @Prop({ required: true })
  txRef: string; // This ref is send to Flutterwave as unique ref for transaction

  @Prop({ required: true })
  destinationCurrency: string;

  @Prop()
  narration?: string;

  // Dest specifics
  @Prop()
  accountBankCode?: string;

  @Prop()
  accountNumber?: string;

  @Prop({ type: Object })
  raw?: any; // API response}

  @Prop()
  flwTxId?: string; // Flutterwave numeric transfer ID

  @Prop({ default: PayoutProvider.FLUTTERWAVE })
  provider: PayoutProvider;

  /**
   * Passerelle concrète utilisée pour ce payout (ex. gateway EasyTransact
   * choisie via la méthode de paiement). Permet de recharger les bons
   * credentials lors de la réconciliation même si la passerelle a été
   * désactivée entre-temps.
   */
  @Prop()
  gatewayId?: string;
}

export const PayoutSchema = SchemaFactory.createForClass(Payout);
PayoutSchema.index({ status: 1, updatedAt: -1 });
PayoutSchema.index({ transactionId: 1 });
PayoutSchema.index({ txRef: 1 });
