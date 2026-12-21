#!/usr/bin/env node
/**
 * Rotation de la clé de chiffrement des données sensibles en base.
 *
 * Contexte : la clé `CRYPT_KEY` du backend était identique à la clé `cryptKey`
 * embarquée dans le frontend. Elle doit donc être considérée comme publique :
 * il faut la remplacer par une nouvelle clé connue du seul backend, puis
 * rechiffrer toutes les données existantes.
 *
 * Ce script rechiffre :
 *   - gateways.credentials
 *   - devs.secretKey / devs.publicKey
 *   - smtps.smtpUser / smtps.smtpPassword
 *   - systems.encryptedGoogleClientId
 *
 * Procédure de rotation (sans interruption) :
 *   1. Déployer le code qui supporte `CRYPT_KEY_PREVIOUS` (fallback en lecture).
 *   2. Dans l'environnement backend (prod ET local), définir :
 *        CRYPT_KEY=<nouvelle clé aléatoire, ex. `openssl rand -base64 48`>
 *        CRYPT_KEY_PREVIOUS=<ancienne clé>
 *      puis redémarrer le backend. Les anciennes données restent lisibles via
 *      le fallback, les nouvelles écritures utilisent la nouvelle clé.
 *   3. Lancer ce script en dry-run puis avec `--apply` :
 *        node scripts/security/rotate-crypt-key.js
 *        node scripts/security/rotate-crypt-key.js --apply
 *   4. Vérifier l'application (paiements, SMTP, login Google), puis retirer
 *      `CRYPT_KEY_PREVIOUS` de l'environnement et redémarrer.
 *
 * Le script est idempotent : un champ déjà rechiffré avec la nouvelle clé est
 * détecté et ignoré. Aucune valeur secrète n'est affichée.
 */
require('dotenv').config();
const crypto = require('crypto');
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');
const ITERATIONS = 100_000;
const KEY_LEN = 32;
const DIGEST = 'sha256';

const TARGETS = [
  { collection: 'gateways', fields: ['credentials'] },
  { collection: 'devs', fields: ['secretKey', 'publicKey'] },
  { collection: 'smtps', fields: ['smtpUser', 'smtpPassword'] },
  { collection: 'systems', fields: ['encryptedGoogleClientId'] },
];

const newKey = process.env.CRYPT_KEY || '';
const oldKey = process.env.CRYPT_KEY_PREVIOUS || '';

function encrypt(plainText, passphrase) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(16);
  const key = crypto.pbkdf2Sync(passphrase, salt, ITERATIONS, KEY_LEN, DIGEST);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plainText, 'utf8'),
    cipher.final(),
  ]);
  const hmac = crypto
    .createHmac('sha256', key)
    .update(Buffer.concat([salt, iv, ciphertext]))
    .digest();
  return [
    salt.toString('base64'),
    iv.toString('base64'),
    ciphertext.toString('base64'),
    hmac.toString('base64'),
  ].join(':');
}

function decrypt(payload, passphrase) {
  const parts = String(payload).split(':');
  if (parts.length !== 4) throw new Error('Invalid payload format');
  const [saltB64, ivB64, ctB64, hmacB64] = parts;
  const salt = Buffer.from(saltB64, 'base64');
  const iv = Buffer.from(ivB64, 'base64');
  const ciphertext = Buffer.from(ctB64, 'base64');
  const hmac = Buffer.from(hmacB64, 'base64');
  const key = crypto.pbkdf2Sync(passphrase, salt, ITERATIONS, KEY_LEN, DIGEST);
  const expected = crypto
    .createHmac('sha256', key)
    .update(Buffer.concat([salt, iv, ciphertext]))
    .digest();
  if (hmac.length !== expected.length || !crypto.timingSafeEqual(hmac, expected)) {
    throw new Error('Invalid HMAC');
  }
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function normalizeMongoUrl(url) {
  const match = String(url || '').match(/^(mongodb\+srv:\/\/)([^:]+):([^@]+)@(.*)$/);
  if (!match) return url;
  return `${match[1]}${encodeURIComponent(match[2])}:${encodeURIComponent(match[3])}@${match[4]}`;
}

async function rotateField(rawValue) {
  // 1) Déjà rechiffré avec la nouvelle clé ?
  try {
    decrypt(rawValue, newKey);
    return { status: 'already', value: rawValue };
  } catch {
    // continue
  }
  // 2) Ancienne clé ?
  let plain;
  try {
    plain = decrypt(rawValue, oldKey);
  } catch {
    // 3) Valeur historique non chiffrée (ex. anciens champs SMTP) : on la
    // chiffre avec la nouvelle clé. Un payload au format 4 parties qui échoue
    // est en revanche considéré comme illisible (mauvaise clé précédente).
    if (String(rawValue).split(':').length !== 4) {
      return { status: 'rotated', value: encrypt(rawValue, newKey) };
    }
    return { status: 'failed', value: rawValue };
  }
  return { status: 'rotated', value: encrypt(plain, newKey) };
}

async function main() {
  if (!process.env.DB_URL) throw new Error('DB_URL manquant');
  if (!newKey) throw new Error('CRYPT_KEY (nouvelle clé) manquant');
  if (!oldKey) throw new Error('CRYPT_KEY_PREVIOUS (ancienne clé) manquant');
  if (newKey === oldKey) throw new Error('CRYPT_KEY et CRYPT_KEY_PREVIOUS sont identiques');

  await mongoose.connect(normalizeMongoUrl(process.env.DB_URL));
  const db = mongoose.connection.db;
  console.log(`[rotate] mode=${APPLY ? 'APPLY' : 'DRY-RUN'}`);

  let totalRotated = 0;
  let totalAlready = 0;
  let totalFailed = 0;

  for (const target of TARGETS) {
    const exists = await db.listCollections({ name: target.collection }).hasNext();
    if (!exists) {
      console.log(`[rotate] ${target.collection}: collection absente, ignorée`);
      continue;
    }
    const collection = db.collection(target.collection);
    const stats = { docs: 0, rotated: 0, already: 0, failed: 0 };
    const batch = [];

    const cursor = collection.find({});
    for await (const doc of cursor) {
      stats.docs += 1;
      const update = {};
      let changed = false;
      for (const field of target.fields) {
        const raw = doc[field];
        if (typeof raw !== 'string' || raw.trim() === '') continue;
        const result = await rotateField(raw);
        if (result.status === 'rotated') {
          update[field] = result.value;
          changed = true;
          stats.rotated += 1;
        } else if (result.status === 'already') {
          stats.already += 1;
        } else {
          stats.failed += 1;
          console.warn(
            `[rotate] ${target.collection}._id=${String(doc._id)} champ=${field}: déchiffrement impossible (clé précédente incorrecte ou donnée non chiffrée)`,
          );
        }
      }
      if (changed) {
        batch.push({ updateOne: { filter: { _id: doc._id }, update: { $set: update } } });
        if (batch.length >= 500) {
          if (APPLY) await collection.bulkWrite(batch, { ordered: false });
          batch.length = 0;
        }
      }
    }
    if (batch.length && APPLY) {
      await collection.bulkWrite(batch, { ordered: false });
    }
    totalRotated += stats.rotated;
    totalAlready += stats.already;
    totalFailed += stats.failed;
    console.log(
      `[rotate] ${target.collection}: docs=${stats.docs} champs_à_rechiffrer=${stats.rotated} déjà_à_jour=${stats.already} échecs=${stats.failed}`,
    );
  }

  console.log(
    `[rotate] total: à_rechiffrer=${totalRotated} déjà_à_jour=${totalAlready} échecs=${totalFailed} écrits=${APPLY ? totalRotated : 0}`,
  );
  if (!APPLY) {
    console.log('[rotate] DRY-RUN : relancer avec --apply pour rechiffrer.');
  }
  if (totalFailed > 0) {
    process.exitCode = 2;
  }

  await mongoose.disconnect();
}

main().catch((error) => {
  console.error('[rotate] ERREUR:', error.message);
  process.exit(1);
});
