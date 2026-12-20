import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { ConfigModule } from '@nestjs/config';
import { EasyTransactService } from './easy-transact.service';

/**
 * Module du client EasyTransact. Fournit uniquement le service HTTP bas niveau
 * (sans accès base) afin d'être importé sans créer de cycle de modules :
 * FlutterwaveModule, PaymentModule et EasyTransactWebhookModule le consomment.
 */
@Module({
  imports: [ConfigModule, HttpModule],
  providers: [EasyTransactService],
  exports: [EasyTransactService],
})
export class EasyTransactModule {}
