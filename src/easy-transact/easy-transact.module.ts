import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { EasyTransactService } from './easy-transact.service';
import { EasyTransactController } from './easy-transact.controller';
import { Gateway, GatewaySchema } from 'src/gateway/gateway.schema';
import { CryptService } from 'src/dev/crypt.service';

/**
 * Module du client EasyTransact. Fournit uniquement le service HTTP bas niveau
 * (sans accès base) afin d'être importé sans créer de cycle de modules :
 * FlutterwaveModule, PaymentModule et EasyTransactWebhookModule le consomment.
 */
@Module({
  imports: [ConfigModule, HttpModule, MongooseModule.forFeature([{ name: Gateway.name, schema: GatewaySchema }])],
  controllers: [EasyTransactController],
  providers: [EasyTransactService, CryptService],
  exports: [EasyTransactService],
})
export class EasyTransactModule {}
