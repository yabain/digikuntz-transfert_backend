/* eslint-disable @typescript-eslint/no-floating-promises */
/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-call */
// Charge .env AVANT tout autre module : les destinations multer et les
// constantes de configuration sont évaluées au chargement des modules.
import 'dotenv/config';
import './common/logger/console-patch';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { AppLogger } from './common/logger';
import { getStaticAssetsMappings } from './common/upload-dir.util';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import * as crypto from 'crypto';
import helmet from 'helmet';
import * as express from 'express';

// Patch pour crypto manquant dans cPanel
if (!(global as any).crypto) {
  (global as any).crypto = crypto;
}

function titleFromOperation(path: string, method: string): string {
  const cleanPath = path
    .replace(/[{}]/g, '')
    .replace(/\//g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  return `${method.toUpperCase()} ${cleanPath || 'root'}`;
}

function ensureErrorSchema(document: any) {
  document.components = document.components || {};
  document.components.schemas = document.components.schemas || {};
  document.components.schemas.ErrorResponse = {
    type: 'object',
    properties: {
      statusCode: { type: 'number', example: 400 },
      timestamp: { type: 'string', format: 'date-time' },
      path: { type: 'string', example: '/transaction/unknown' },
      message: {
        oneOf: [
          { type: 'string', example: 'Bad Request' },
          { type: 'array', items: { type: 'string' } },
        ],
      },
    },
  };
}

function enhanceSwaggerDocument(document: any): any {
  ensureErrorSchema(document);

  document.paths = document.paths || {};
  for (const [path, pathItem] of Object.entries<any>(document.paths)) {
    const operations = pathItem || {};
    for (const method of Object.keys(operations)) {
      const op = operations[method];
      if (!op || typeof op !== 'object') continue;

      if (!op.summary) {
        op.summary = titleFromOperation(path, method);
      }
      if (!op.description) {
        op.description =
          'Automatically documented endpoint. Add a domain-specific description for better precision.';
      }

      op.responses = op.responses || {};
      if (!op.responses['200'] && !op.responses['201'] && method !== 'delete') {
        op.responses['200'] = {
          description: 'Operation completed successfully.',
        };
      }
      if (!op.responses['204'] && method === 'delete') {
        op.responses['204'] = {
          description: 'Deletion completed successfully.',
        };
      }

      const defaultErrorRef = {
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' },
          },
        },
      };

      if (!op.responses['400']) {
        op.responses['400'] = {
          description: 'Invalid request.',
          ...defaultErrorRef,
        };
      }
      if (!op.responses['401']) {
        op.responses['401'] = {
          description: 'Authentication required.',
          ...defaultErrorRef,
        };
      }
      if (!op.responses['403']) {
        op.responses['403'] = {
          description: 'Access denied.',
          ...defaultErrorRef,
        };
      }
      if (!op.responses['404']) {
        op.responses['404'] = {
          description: 'Resource not found.',
          ...defaultErrorRef,
        };
      }
      if (!op.responses['500']) {
        op.responses['500'] = {
          description: 'Internal server error.',
          ...defaultErrorRef,
        };
      }

      // Ajoute un requestBody generique si absent pour POST/PUT/PATCH
      if (
        ['post', 'put', 'patch'].includes(method.toLowerCase()) &&
        !op.requestBody
      ) {
        op.requestBody = {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: true,
              },
            },
          },
        };
      }
    }
  }

  return document;
}

function getAllowedCorsOrigins(): string[] {
  const productionDefaults = [
    'https://payments.digikuntz.com',
    'http://localhost',
    'https://localhost',
    'http://localhost:8100',
    'https://localhost:8100',
    'http://localhost:4200',
    'https://localhost:4200',
    'capacitor://localhost',
    'ionic://localhost',
  ];
  const developmentDefaults = [...productionDefaults, 'http://localhost:3000'];

  const configured = String(process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const defaults =
    process.env.NODE_ENV === 'production'
      ? productionDefaults
      : developmentDefaults;

  return [...new Set([...defaults, ...configured])];
}

async function bootstrap() {
  const appLogger = new AppLogger();
  appLogger.setContext('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: appLogger,
    // Le parsing JSON est enregistré explicitement plus bas avec `verify`
    // (capture du corps brut pour la signature HMAC des webhooks EasyTransact).
    // Sans cette option, le parseur intégré de Nest consommerait le corps avant
    // notre middleware et `req.rawBody` resterait vide.
    bodyParser: false,
  });

  // --- Handlers globaux pour éviter que le backend tombe ---
  process.on('uncaughtException', (err) => {
    appLogger.error(`Uncaught Exception: ${err.message}`, err.stack);
  });

  process.on('unhandledRejection', (reason, promise) => {
    appLogger.error(
      `Unhandled Rejection at: ${String(promise)} reason: ${String(reason)}`,
    );
  });

  const allowedCorsOrigins = getAllowedCorsOrigins();

  // --- Sécurité HTTP (helmet) ---
  const helmetOptions: any = {
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'script-src': ["'self'", "'unsafe-inline'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:'],
        'font-src': ["'self'", 'data:'],
        'connect-src': ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    // Autorise le frontend (payments.digikuntz.com) à intégrer les images
    // uploadées (https://app.digikuntz.com/assets/images/...) dans les pages.
    // Sans cela, helmet envoie `Cross-Origin-Resource-Policy: same-origin`
    // et le navigateur bloque l'affichage cross-origin des images.
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  };
  if (process.env.NODE_ENV !== 'production') {
    // HSTS uniquement en production pour ne pas bloquer le dev en HTTP local
    helmetOptions.strictTransportSecurity = false;
  }
  app.use(helmet(helmetOptions));

  // Limite de taille des corps de requête JSON (anti-DoS)
  // Capture du corps brut JSON UNIQUEMENT pour les webhooks à signature HMAC
  // (EasyTransact : HMAC sur `rawBody + timestamp`). On ne conserve pas le
  // corps brut des autres requêtes : `POST/PUT /gateways` contient les
  // credentials en clair, inutile de les garder en mémoire au-delà du parsing.
  app.use(
    express.json({
      limit: '1mb',
      verify: (req: any, _res, buf) => {
        const path = String(req.originalUrl || req.url || '').split('?')[0];
        if (path.endsWith('/easy-transact/webhook')) {
          req.rawBody = Buffer.from(buf);
        }
      },
    }),
  );
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // Utiliser le proxy (nginx) pour lire la vraie IP via X-Forwarded-For
  app.set(
    'trust proxy',
    process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) : 1,
  );

  app.enableCors({
    origin: (origin, callback) => {
      // Non-browser integrations do not send Origin and are not controlled by CORS.
      if (!origin) {
        return callback(null, true);
      }
      if (
        process.env.NODE_ENV !== 'production' &&
        allowedCorsOrigins.includes('*')
      ) {
        return callback(null, true);
      }
      if (allowedCorsOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Accept',
      'X-Requested-With',
      'Origin',
      'X-User-Id',
      'X-Secret-Key',
    ],
    exposedHeaders: ['Authorization', 'Content-Length'],
    credentials: true, // Si vous avez besoin des cookies/sessions
    preflightContinue: false,
    optionsSuccessStatus: 204,
  });
  app.use((req, res, next) => {
    res.setHeader(
      'Cache-Control',
      'no-store, no-cache, must-revalidate, proxy-revalidate',
    );
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
  });
  // Gestion spécifique des requêtes OPTIONS
  app.use((req, res, next) => {
    if (req.method === 'OPTIONS') {
      res.header('Access-Control-Allow-Methods', 'GET,PUT,POST,DELETE,OPTIONS');
      res.header(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, Accept, Origin, X-Requested-With, X-User-Id, X-Secret-Key',
      );
      return res.status(204).send();
    }
    next();
  });

  // Validation globale
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Fichiers statiques — répertoire d'upload configurable via UPLOAD_DIR /
  // UPLOAD_DIR_LOCAL (voir src/common/upload-dir.util.ts). Les prefixes
  // publics historiques (/uploads, /assets/images) sont préservés pour ne pas
  // casser les URLs déjà stockées en base.
  for (const { prefix, root } of getStaticAssetsMappings()) {
    app.useStaticAssets(root, {
      prefix,
      index: false,
    });
  }

  app.useGlobalFilters(new AllExceptionsFilter());

  // Swagger — accessible uniquement hors production
  if (process.env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('digiKUNTZ Payments API')
      .setDescription(
        'Official digiKUNTZ Payments API documentation with standardized responses and error models.',
      )
      .setVersion('1.0')
      .addServer('http://127.0.0.1:3002', 'Local')
      .addServer('https://app.digikuntz.com', 'Production')
      .setContact(
        'digiKUNTZ Engineering',
        'https://digikuntz.com',
        'support@digikuntz.com',
      )
      .addBearerAuth()
      .build();
    const rawDocument = SwaggerModule.createDocument(app, config);
    const document = enhanceSwaggerDocument(rawDocument);
    SwaggerModule.setup('api/docs', app, document);
    SwaggerModule.setup('api-docs', app, document);
    SwaggerModule.setup('api-doc', app, document);
  }

  // await app.listen(process.env.PORT ?? 3002, '0.0.0.0'); // Sstart Backend on port 3002 because 3000 is already used on server
  const port = Number(process.env.PORT) || 3002;
  await app.listen(port, '127.0.0.1');

  appLogger.info(
    `digiKUNTZ Payments backend Application is running on: ${await app.getUrl()}`,
  );
}

bootstrap().catch((error: unknown) => {
  // Sans ce catch, une erreur de démarrage (ex. UPLOAD_DIR invalide, voir
  // `getStaticAssetsMappings`) était absorbée par le handler
  // `unhandledRejection` ci-dessus, qui journalise sans quitter : le processus
  // restait vivant SANS écouter le port. Un échec de démarrage doit être visible
  // et non ambigu, donc on sort en erreur.
  //
  // `appLogger` est local à `bootstrap` et n'existe donc plus ici : on crée un
  // logger dédié plutôt que de le remonter au niveau du module.
  const bootLogger = new AppLogger();
  bootLogger.setContext('Bootstrap');

  const message =
    error instanceof Error ? error.message : 'unknown startup error';
  const stack = error instanceof Error ? error.stack : undefined;

  bootLogger.error(`Fatal error during startup: ${message}`, stack);
  process.exit(1);
});
