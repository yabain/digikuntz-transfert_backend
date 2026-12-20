import { Module, forwardRef } from '@nestjs/common';
import { FlutterwaveModule } from 'src/flutterwave/flutterwave.module';
import { EasyTransactWebhookController } from './easy-transact-webhook.controller';

/**
 * Module du contrôleur webhook EasyTransact. Imports en `forwardRef` vers
 * `FlutterwaveModule` (qui exporte `EasyTransactPayinService`) : aucun cycle
 * n'est créé car `FlutterwaveModule` n'importe pas ce module.
 */
@Module({
  imports: [forwardRef(() => FlutterwaveModule)],
  controllers: [EasyTransactWebhookController],
})
export class EasyTransactWebhookModule {}
