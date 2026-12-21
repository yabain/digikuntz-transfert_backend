#!/usr/bin/env node
/**
 * Redacte les secrets déjà persistés dans la collection `auditlogs`.
 *
 * Contexte : l'ancien `AuditLogInterceptor` ne masquait que quelques clés
 * exactes. Les corps de `POST/PUT /gateways` (objet `credentials`), de
 * `/auth/signin` (`password`, `idToken`, `challengeToken`) et de
 * `/smtp/update` (`smtpPassword`) ont donc été stockés en clair dans
 * `metadata.requestBody`.
 *
 * Le script est idempotent, ne touche qu'aux clés sensibles et remplace leur
 * valeur par `[REDACTED]`. Par défaut il ne fait qu'un audit (dry-run) ;
 * `--apply` écrit les corrections par lots.
 *
 * Usage :
 *   node scripts/security/redact-audit-secrets.js
 *   node scripts/security/redact-audit-secrets.js --apply
 */
require('dotenv').config();
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');
const COLLECTION = 'auditlogs';
const BATCH_SIZE = 500;

const SENSITIVE_KEYS = new Set([
  'password',
  'newpassword',
  'currentpassword',
  'passwordhash',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'challengetoken',
  'paytoken',
  'credential',
  'credentials',
  'apikey',
  'secret',
  'clientsecret',
  'pin',
  'passphrase',
  'authorization',
  'signature',
  'hmac',
]);

const SENSITIVE_KEY_PATTERN =
  /(password|passphrase|secret|token|credential|authorization|apikey|privatekey|encryptionkey|primarykey|secondarykey|secretkey|accesskey|authkey|signature|hmac|pin)$/i;

function isSensitiveKey(key) {
  const normalized = String(key).replace(/[-_\s]/g, '').toLowerCase();
  return SENSITIVE_KEYS.has(normalized) || SENSITIVE_KEY_PATTERN.test(normalized);
}

function isOpaqueObject(value) {
  return (
    value instanceof Date ||
    Buffer.isBuffer(value) ||
    typeof value?._bsontype === 'string' ||
    typeof value?.toHexString === 'function'
  );
}

function sanitize(value, stats) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((item) => sanitize(item, stats));
  if (typeof value !== 'object') return value;
  if (isOpaqueObject(value)) return value;

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (isSensitiveKey(key)) {
      out[key] = '[REDACTED]';
      stats.keys[key] = (stats.keys[key] || 0) + 1;
    } else if (val !== null && typeof val === 'object') {
      out[key] = sanitize(val, stats);
    } else {
      out[key] = val;
    }
  }
  return out;
}

function normalizeMongoUrl(url) {
  const match = String(url || '').match(/^(mongodb\+srv:\/\/)([^:]+):([^@]+)@(.*)$/);
  if (!match) return url;
  return `${match[1]}${encodeURIComponent(match[2])}:${encodeURIComponent(match[3])}@${match[4]}`;
}

async function main() {
  if (!process.env.DB_URL) throw new Error('DB_URL manquant');
  await mongoose.connect(normalizeMongoUrl(process.env.DB_URL));
  const collection = mongoose.connection.db.collection(COLLECTION);

  const filter = { metadata: { $exists: true, $ne: null } };
  const total = await collection.countDocuments(filter);
  console.log(`[audit] collection=${COLLECTION} documents avec metadata=${total} mode=${APPLY ? 'APPLY' : 'DRY-RUN'}`);

  const stats = { scanned: 0, changed: 0, keys: {} };
  const samples = [];
  let batch = [];
  let written = 0;

  const cursor = collection.find(filter, { projection: { _id: 1, metadata: 1, path: 1, method: 1 } });
  for await (const doc of cursor) {
    stats.scanned += 1;
    const docStats = { keys: {} };
    const before = JSON.stringify(doc.metadata);
    const sanitized = sanitize(doc.metadata, docStats);
    const after = JSON.stringify(sanitized);
    if (before === after) continue;

    stats.changed += 1;
    for (const [key, count] of Object.entries(docStats.keys)) {
      stats.keys[key] = (stats.keys[key] || 0) + count;
    }
    if (samples.length < 10) {
      samples.push({ path: doc.path, method: doc.method, keys: Object.keys(docStats.keys) });
    }
    batch.push({
      updateOne: {
        filter: { _id: doc._id },
        update: { $set: { metadata: sanitized } },
      },
    });

    if (batch.length >= BATCH_SIZE) {
      if (APPLY) {
        const result = await collection.bulkWrite(batch, { ordered: false });
        written += result.modifiedCount || 0;
      }
      batch = [];
    }
  }

  if (batch.length && APPLY) {
    const result = await collection.bulkWrite(batch, { ordered: false });
    written += result.modifiedCount || 0;
  }

  console.log(`[audit] scannés=${stats.scanned} à corriger=${stats.changed} écrits=${APPLY ? written : 0}`);
  console.log('[audit] clés sensibles rencontrées (noms uniquement):', JSON.stringify(stats.keys, null, 2));
  if (samples.length) {
    console.log('[audit] exemples de chemins concernés:', JSON.stringify(samples, null, 2));
  }
  if (!APPLY) {
    console.log('[audit] DRY-RUN : relancer avec --apply pour corriger.');
  }

  await mongoose.disconnect();
}

main().catch((error) => {
  console.error('[audit] ERREUR:', error.message);
  process.exit(1);
});
