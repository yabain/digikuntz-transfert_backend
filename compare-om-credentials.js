/* Compare les credentials du gateway orange_cm (base) vs celles du .env du
 * minibackend, SANS afficher les valeurs — affiche juste IDENTIQUE/DIFFERENT. */
require('dotenv').config({ path: '/Users/flambel/Documents/GitHub/digikuntz-transfert_backend/.env' });
const fs = require('fs');
const mnvMinibackend = require('/Users/flambel/Downloads/nestjs-om-backend/node_modules/dotenv')
  ? null
  : null;
const mongoose = require('mongoose');
const crypto = require('crypto');

function buildUri(raw) {
  const m = /^(mongodb\+srv:\/\/)([^:]+):([^@]+)@(.*)$/.exec(raw);
  if (m) return `${m[1]}${encodeURIComponent(m[2])}:${encodeURIComponent(m[3])}@${m[4]}`;
  return raw;
}
function decrypt(payload, passphrase) {
  const parts = String(payload).split(':');
  if (parts.length !== 4) throw new Error('format');
  const key = crypto.pbkdf2Sync(passphrase, Buffer.from(parts[0], 'base64'), 100000, 32, 'sha256');
  const d = crypto.createDecipheriv('aes-256-cbc', key, Buffer.from(parts[1], 'base64'));
  return Buffer.concat([d.update(Buffer.from(parts[2], 'base64')), d.final()]).toString('utf8');
}

// Lire le .env du minibackend (parse simple)
const miniEnv = {};
try {
  const content = fs.readFileSync('/Users/flambel/Downloads/nestjs-om-backend/.env', 'utf8');
  for (const line of content.split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) miniEnv[m[1]] = m[2];
  }
} catch (e) { console.log('impossible lire .env minibackend:', e.message); }

async function main() {
  await mongoose.connect(buildUri(process.env.DB_URL));
  const gw = await mongoose.connection.db.collection('gateways').findOne({ type: 'orange_cm' });
  if (!gw) { console.log('pas de gateway'); return; }
  const creds = JSON.parse(decrypt(gw.credentials, process.env.CRYPT_KEY));

  const mapping = {
    ORANGE_CLIENT_ID: 'clientId/ORANGE_CLIENT_ID',
    ORANGE_CLIENT_SECRET: 'clientSecret/ORANGE_CLIENT_SECRET',
    ORANGE_X_AUTH_TOKEN: 'xAuthToken/ORANGE_X_AUTH_TOKEN',
    ORANGE_CHANNEL_USER_MSISDN: 'channelUserMsisdn/ORANGE_CHANNEL_USER_MSISDN',
    ORANGE_PIN: 'pin/ORANGE_PIN',
    ORANGE_TOKEN_URL: 'tokenUrl/ORANGE_TOKEN_URL',
    ORANGE_BASE_URL: 'baseUrl/ORANGE_BASE_URL',
    ORANGE_API_VERSION: 'apiVersion/ORANGE_API_VERSION',
    ORANGE_TIMEOUT_MS: 'timeoutMs/ORANGE_TIMEOUT_MS',
    ORANGE_NOTIF_URL: 'notifUrl/ORANGE_NOTIF_URL',
  };
  console.log('=== Comparaison gateway vs .env minibackend ===');
  for (const [gatewayKey, miniKey] of Object.entries(mapping)) {
    const gwVal = creds[gatewayKey] ?? '';
    const mbVal = miniEnv[miniKey.split('/')[1]] ?? miniEnv[miniKey.split('/')[0]] ?? '';
    const same = String(gwVal) === String(mbVal);
    console.log(
      `${gatewayKey.padEnd(28)} gateway=${String(gwVal).length}ch  minibackend=${String(mbVal).length}ch  → ${same ? 'IDENTIQUE' : 'DIFFERENT'}`,
    );
  }
  // Champs minibackend absents du gateway
  const miniKeys = ['ORANGE_CLIENT_ID', 'ORANGE_CLIENT_SECRET', 'ORANGE_X_AUTH_TOKEN', 'ORANGE_CHANNEL_USER_MSISDN', 'ORANGE_PIN'];
  console.log('=== Présence dans gateway ===');
  for (const k of miniKeys) console.log(`  ${k}: ${creds[k] ? 'présent' : 'ABSENT'}`);
  await mongoose.disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });