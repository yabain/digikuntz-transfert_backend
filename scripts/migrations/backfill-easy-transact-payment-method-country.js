#!/usr/bin/env node
/**
 * Rattache les méthodes de paiement EasyTransact XAF à leur pays.
 *
 * Les méthodes « OM Easy Transact » et « MTN MoMo » ont été créées sans
 * `countryId`, ce qui les rendait invisibles sur les endpoints
 * `/payment-methods/country/:id` (page de retrait, transfert, solde système).
 * Le script est idempotent : il ne modifie que les méthodes EasyTransact XAF
 * dont le `countryId` est absent / nul / `"undefined"`.
 *
 * Usage : node scripts/migrations/backfill-easy-transact-payment-method-country.js
 */
require('dotenv').config();
const mongoose = require('mongoose');

const CAMEROON_COUNTRY_CODE = '237';
const CURRENCY = 'XAF';

function normalizeMongoUrl(raw) {
  const match = /^(mongodb(?:\+srv)?:\/\/)([\s\S]*)$/.exec(raw || '');
  if (!match) return raw;
  const rest = match[2];
  const at = rest.lastIndexOf('@');
  if (at < 0) return raw;
  const credentials = rest.slice(0, at);
  const hostAndRest = rest.slice(at + 1);
  const colon = credentials.indexOf(':');
  if (colon < 0) return raw;
  const username = credentials.slice(0, colon);
  const password = credentials.slice(colon + 1);
  return (
    match[1] +
    encodeURIComponent(username) +
    ':' +
    encodeURIComponent(password) +
    '@' +
    hostAndRest
  );
}

async function main() {
  if (!process.env.DB_URL) {
    throw new Error('DB_URL is missing from the environment');
  }

  await mongoose.connect(normalizeMongoUrl(process.env.DB_URL));
  try {
    const db = mongoose.connection.db;
    const country = await db
      .collection('countries')
      .findOne({ code: CAMEROON_COUNTRY_CODE });
    if (!country) {
      throw new Error(`Country with code ${CAMEROON_COUNTRY_CODE} not found`);
    }

    const gateways = await db
      .collection('gateways')
      .find(
        { type: 'easy_transact', currency: CURRENCY },
        { projection: { _id: 1 } },
      )
      .toArray();
    if (!gateways.length) {
      console.log(`No EasyTransact gateway found for ${CURRENCY}; nothing to do`);
      return;
    }

    const filter = {
      gatewayId: { $in: gateways.map((gateway) => gateway._id) },
      currency: CURRENCY,
      $or: [
        { countryId: { $exists: false } },
        { countryId: null },
        { countryId: 'undefined' },
      ],
    };

    const before = await db.collection('paymentmethods').find(filter).toArray();
    console.log(
      `EasyTransact ${CURRENCY} methods without countryId: ${before.length}`,
    );
    for (const method of before) {
      console.log(`- ${String(method._id)} ${method.name}`);
    }

    const result = await db
      .collection('paymentmethods')
      .updateMany(filter, { $set: { countryId: country._id, updatedAt: new Date() } });
    console.log(`Updated: ${result.modifiedCount}`);
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
