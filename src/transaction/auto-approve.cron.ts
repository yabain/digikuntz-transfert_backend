import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Cron } from '@nestjs/schedule';
import { Transaction } from '../transaction/transaction.schema';
import { TStatus } from '../transaction/transaction.schema';
import { DevService, AutoApproveMode } from '../dev/dev.service';
import { FlutterwaveService } from '../flutterwave/flutterwave.service';

@Injectable()
export class AutoApprovePayoutCron {
  private readonly logger = new Logger(AutoApprovePayoutCron.name);

  constructor(
    @InjectModel(Transaction.name) private transactionModel: Model<Transaction>,
    private fwService: FlutterwaveService,
    private devService: DevService,
  ) {}

  @Cron('*/5 * * * *')
  async handleAutoApprove() {
    const mode = this.devService.getAutoApproveState();

    if (mode === AutoApproveMode.DISABLED) return;

    // Définir le cutoff selon le mode :
    //   IMMEDIATE => aucun délai (valeur très ancienne)
    //   ONE_HOUR  => 60 min
    const oneHourMs = 60 * 60 * 1000;
    const cutoff = mode === AutoApproveMode.ONE_HOUR
      ? new Date(Date.now() - oneHourMs)
      : new Date(0); // epoch => everything qualifies for IMMEDIATE

    const pending = await this.transactionModel
      .find({
        status: TStatus.PAYINSUCCESS,
        updatedAt: { $lt: cutoff },
        $or: [
          { transactionType: 'transfer' },
          { transactionType: 'withdrawal' },
          { transactionType: 'systemWithdrawal' },
          { transactionType: 'apiCall', isApiPayout: true },
        ],
      })
      .lean()
      .exec();

    if (!pending.length) return;

    const label = mode === AutoApproveMode.ONE_HOUR
      ? 'older than 60min'
      : 'immediate (no age filter)';

    this.logger.log(`Auto-approve (${label}): ${pending.length} pending payout(s)`);

    for (const tx of pending) {
      if (!tx.userId) continue;
      try {
        await this.fwService.payout(String(tx._id), String(tx.userId));
        this.logger.log(`Auto-approved payout transaction ${tx._id}`);
      } catch (err: any) {
        this.logger.error(`Auto-approve failed for ${tx._id}: ${err?.message || err}`);
      }
    }
  }
}
