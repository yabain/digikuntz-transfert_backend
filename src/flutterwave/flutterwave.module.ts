import { Module, forwardRef } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { MongooseModule } from '@nestjs/mongoose';
import { ConfigModule } from '@nestjs/config';
import { FlutterwaveService } from './flutterwave.service';
import { FlutterwaveApiService } from './flutterwave-api.service';
import { PayinRouteService } from './payin-route.service';
import { FlutterwaveController } from './flutterwave.controller';
import { Payin, PayinSchema } from 'src/payin/payin.schema';
import { Payout, PayoutSchema } from 'src/payout/payout.schema';
import { PayinService } from 'src/payin/payin.service';
import { PayoutService } from 'src/payout/payout.service';
import { TransactionService } from 'src/transaction/transaction.service';
import {
  Transaction,
  TransactionSchema,
} from 'src/transaction/transaction.schema';
import { Balance, BalanceSchema } from 'src/balance/balance.schema';
import {
  BalanceMovement,
  BalanceMovementSchema,
} from 'src/balance/balance-movement.schema';
import { BalanceService } from 'src/balance/balance.service';
import { UserService } from 'src/user/user.service';
import { User, UserSchema } from 'src/user/user.schema';
import { SubscriptionService } from 'src/plans/subscription/subscription.service';
import {
  Subscription,
  SubscriptionSchema,
} from 'src/plans/subscription/subscription.schema';
import { ItemService } from 'src/plans/item/item.service';
import { OptionsService } from 'src/plans/options/options.service';
import { Item, ItemSchema } from 'src/plans/item/item.shema';
import { Plans, PlansSchema } from 'src/plans/plans.schema';
import { Options, OptionsSchema } from 'src/plans/options/options.shema';
import { Email, EmailSchema } from 'src/email/email.schema';
import { Smtp, SmtpSchema } from 'src/email/smtp/smtp.schema';
import { WhatsappModule } from 'src/wa/whatsapp.module';
import { ServicePaymentService } from 'src/service/service-payment/service-payment.service';
import {
  ServicePayment,
  ServicePaymentSchema,
} from 'src/service/service-payment/service-payment.schema';
import { AppCacheModule } from '../cache/cache.module';
import { PlansModule } from 'src/plans/plans.module';
import { SystemModule } from 'src/system/system.module';
import { OperationNotificationService } from 'src/notification/operation-notification.service';
import { FundraisingModule } from 'src/fundraising/fundraising.module';
import { PaystackModule } from 'src/paystack/paystack.module';
import { PaymentRequestModule } from 'src/payment-request/payment-request.module';
import { MpesaModule } from 'src/mpesa/mpesa.module';
import { PaymentMethodModule } from 'src/payment-method/payment-method.module';
import { PaymentModule } from 'src/payment/payment.module';
import { InvoiceModule } from 'src/invoice/invoice.module';
import { OrangeCmModule } from 'src/orange-cm/orange-cm.module';
import { MtnCmModule } from 'src/mtn-cm/mtn-cm.module';
import { Gateway, GatewaySchema } from 'src/gateway/gateway.schema';
import { SystemBalanceModule } from 'src/system-balance/system-balance.module';
import { SystemBalanceService } from 'src/system-balance/system-balance.service';
import { EmailModule } from 'src/email/email.module';
import { CommissionResolverModule } from 'src/common/services/commission-resolver.module';
import { CryptService } from 'src/dev/crypt.service';
import { EasyTransactModule } from 'src/easy-transact/easy-transact.module';
import { EasyTransactPayinService } from 'src/easy-transact/easy-transact-payin.service';
import { EasyTransactPayoutService } from 'src/easy-transact/easy-transact-payout.service';

@Module({
  imports: [
    EmailModule,
    ConfigModule,
    HttpModule,
    PaystackModule,
    MpesaModule,
    forwardRef(() => PaymentMethodModule),
    forwardRef(() => PaymentModule),
    forwardRef(() => WhatsappModule),
    forwardRef(() => PlansModule),
    forwardRef(() => FundraisingModule),
    forwardRef(() => PaymentRequestModule),
    forwardRef(() => InvoiceModule),
    // Services natifs Cameroun (Orange CM / MTN CM) : utilisés par
    // `PayinRouteService` pour la voie native parallèle du pay-in.
    OrangeCmModule,
    MtnCmModule,
    // Client EasyTransact (API partenaire + HMAC) partagé par l'aiguillage et
    // le service de réconciliation/webhook.
    EasyTransactModule,
    SystemModule,
    SystemBalanceModule,
    AppCacheModule,
    CommissionResolverModule,
    MongooseModule.forFeature([
      { name: Payin.name, schema: PayinSchema },
      { name: Payout.name, schema: PayoutSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: Balance.name, schema: BalanceSchema },
      { name: BalanceMovement.name, schema: BalanceMovementSchema },
      { name: User.name, schema: UserSchema },
      { name: Subscription.name, schema: SubscriptionSchema },
      { name: Item.name, schema: ItemSchema },
      { name: Plans.name, schema: PlansSchema },
      { name: Options.name, schema: OptionsSchema },
      { name: Email.name, schema: EmailSchema },
      { name: Smtp.name, schema: SmtpSchema },
      { name: ServicePayment.name, schema: ServicePaymentSchema },
      { name: Gateway.name, schema: GatewaySchema },
    ]),
  ],
  controllers: [FlutterwaveController],
  providers: [
    CryptService,
    FlutterwaveService,
    FlutterwaveApiService,
    // Aiguillage des encaissements (direct / hébergé). Fourni DANS ce module pour
    // qu'il partage l'instance de `FlutterwaveService` — et donc le `PayinService`
    // de ce module, celui qui reçoit `setCredentials` (il existe une seconde
    // instance de `PayinService` côté `PayinModule`).
    PayinRouteService,
    EasyTransactPayinService,
    EasyTransactPayoutService,
    PayinService,
    PayoutService,
    TransactionService,
    BalanceService,
    SystemBalanceService,
    UserService,
    SubscriptionService,
    ItemService,
    OptionsService,
    ServicePaymentService,
    OperationNotificationService,
  ],
  exports: [
    FlutterwaveService,
    FlutterwaveApiService,
    PayinRouteService,
    EasyTransactPayinService,
    EasyTransactPayoutService,
  ],
})
export class FlutterwaveModule {}
