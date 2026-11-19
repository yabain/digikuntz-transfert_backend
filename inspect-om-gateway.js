/* Diagnostic : vérifie le mapping des CLÉS des credentials du gateway orange_cm
 * stocké en base, SANS jamais afficher les valeurs (secrets). */
require('dotenv').config();
const mongoose = require('mongoose');

// Réplique la transformation de DB_URL faite par le backend (encodeURIComponent).
function buildUri(raw) {
  const m = /^(mongodb\+srv:\/\/)([^:]+):([^@]+)@(.*)$/.exec(raw);
  if (m) {
    const prefix = m[1];
    const username = m[2];
    const password = m[3];
    const suffix = m[4];
    return `${prefix}${encodeURIComponent(username)}:${encodeURIComponent(password)}@${suffix}`;
  }
  return raw;
}

// Réimplémentation minimale du déchiffrement (CryptService: salt:iv:cipher:hmac,
// AES-256-CBC, clé dérivée par pbkdf2 sha256 100000 itérations).
const crypto = require('crypto');

function decryptWithPassphrase(payload, passphrase) {
  const parts = String(payload).split(':');
  if (parts.length !== 4) throw new Error('format invalide');
  const [saltB64, ivB64, cipherB64] = parts;
  const key = crypto.pbkdf2Sync(passphrase, Buffer.from(saltB64, 'base64'), 100000, 32, 'sha256');
  const iv = Buffer.from(ivB64, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([decipher.update(Buffer.from(cipherB64, 'base64')), decipher.final()]).toString('utf8');
}

async function main() {
  const url = process.env.DB_URL;
  if (!url) { console.log('DB_URL manquant'); return; }
  await mongoose.connect(buildUri(url));
  const gateway = await mongoose.connection.db
    .collection('gateways')
    .findOne({ type: 'orange_cm' });
  if (!gateway) { console.log('AUCUN gateway orange_cm trouvé en base'); return; }
  console.log('gateway trouvé:', gateway._id.toString(), '| isActive:', gateway.isActive, '| currency:', gateway.currency);
  try {
    const creds = JSON.parse(decryptWithPassphrase(gateway.credentials, process.env.CRYPT_KEY));
    console.log('=== CLÉS de credentials (valeurs MASQUÉES) ===');
    for (const k of Object.keys(creds)) {
      let sample = '';
      if (typeof creds[k] === 'string' && creds[k]) {
        sample = creds[k].slice(0, 3) + '***' + creds[k].slice(-2);
      }
      console.log(`  ${k} = ${sample} (${typeof creds[k]})`);
    }
  } catch (e) {
    console.log('Échec déchiffrement credentials:', e.message);
  }
  await mongoose.disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });