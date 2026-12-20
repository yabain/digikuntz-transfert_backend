/* eslint-disable @typescript-eslint/require-await */
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { ScheduleModule } from '@nestjs/schedule';
import { UserModule } from './user/user.module';
import { CountryModule } from './country/country.module';
import { CityModule } from './city/city.module';
import { SystemModule } from './system/system.module';
import { RevokedTokenModule } from './revoked-token/revoked-token.module';
import { EmailModule } from './email/email.module';
import { ConfigService } from '@nestjs/config';
import { NotificationModule } from './notification/notification.module';
import { TransactionModule } from './transaction/transaction.module';
import { AlertModule } from './alert/alert.module';
import { ExchangeModule } from './exchange/exchange.module';
import { NewsletterModule } from './newsletter/newsletter.module';
import { ProspectsModule } from './prospects/prospects.module';
import { AnnouncementsModule } from './announcements/announcements.module';
import { SubscriptionModule } from './plans/subscription/subscription.module';
import { OptionsModule } from './plans/options/options.module';
import { BalanceModule } from './balance/balance.module';
import { PlansModule } from './plans/plans.module';
import { PayinModule } from './payin/payin.module';
import { PayoutModule } from './payout/payout.module';
import { FlutterwaveModule } from './flutterwave/flutterwave.module';
import { SmtpModule } from './email/smtp/smtp.module';
import { DevModule } from './dev/dev.module';
import { WhatsappModule } from './wa/whatsapp.module';
import { UserSettingsModule } from './userSettings/userSettings.module';
import { ServiceModule } from './service/service.module';
import { AppCacheModule } from './cache/cache.module';
import { FundraisingModule } from './fundraising/fundraising.module';
import { PaymentRequestModule } from './payment-request/payment-request.module';
import { PaymentMethodModule } from './payment-method/payment-method.module';
import { TrackingModule } from './tracking/tracking.module';
import { AuditLogModule } from './audit-log/audit-log.module';
import { GatewayModule } from './gateway/gateway.module';
import { OrangeCmModule } from './orange-cm/orange-cm.module';
import { MtnCmModule } from './mtn-cm/mtn-cm.module';
import { DistributedLockModule } from './distributed-lock/distributed-lock.module';
import { LoggerModule } from './common/logger';
import { TraceModule } from './common/trace';
import { IdempotencyModule } from './common/idempotency/idempotency.module';
import { InvoiceModule } from './invoice/invoice.module';
import { SystemBalanceModule } from './system-balance/system-balance.module';
import { EasyTransactWebhookModule } from './easy-transact/easy-transact-webhook.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      envFilePath: '.env',
      isGlobal: true,
    }),
    // Rate-limiting global: 100 requêtes / minute / IP
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
    ScheduleModule.forRoot(),
    DistributedLockModule,
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (configService: ConfigService) => {
        const dbUrl = configService.get<string>('DB_URL');
        if (!dbUrl) {
          throw new Error('DB_URL not found in environment variables');
        }

        const credentialsRegex = /^(mongodb\+srv:\/\/)([^:]+):([^@]+)@(.*)$/;
        const match = dbUrl.match(credentialsRegex);

        if (match) {
          const prefix = match[1];
          const username = match[2];
          const password = match[3];
          const suffix = match[4];
          const encodedPassword = encodeURIComponent(password);
          const newUrl = `${prefix}${encodeURIComponent(
            username,
          )}:${encodedPassword}@${suffix}`;
          return {
            uri: newUrl,
          };
        }

        return {
          uri: dbUrl,
        };
      },
    }),
    UserModule,
    AuthModule,
    CountryModule,
    CityModule,
    SystemModule,
    RevokedTokenModule,
    EmailModule,
    NotificationModule,
    TransactionModule,
    AlertModule,
    ExchangeModule,
    NewsletterModule,
    ProspectsModule,
    AnnouncementsModule,
    SubscriptionModule,
    OptionsModule,
    BalanceModule,
    PlansModule,
    PayinModule,
    PayoutModule,
    FlutterwaveModule,
    OrangeCmModule,
    MtnCmModule,
    SmtpModule,
    WhatsappModule,
    UserSettingsModule,
    ServiceModule,
    AppCacheModule,
    FundraisingModule,
    PaymentRequestModule,
    PaymentMethodModule,
    TrackingModule,
    InvoiceModule,
    DevModule,
    AuditLogModule,
    GatewayModule,
    LoggerModule,
    TraceModule,
    IdempotencyModule,
    SystemBalanceModule,
    EasyTransactWebhookModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
