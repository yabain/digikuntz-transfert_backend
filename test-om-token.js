/* Test minimal : obtient le token OAuth2 Orange avec les credentials du gateway,
 * exactement comme OrangeCmService le fait (Basic auth). N'envoie aucune
 * transaction. Affiche la réponse réelle d'apistore. */
require('dotenv').config();
const https = require('https');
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

function post(url, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname, path: u.pathname, method: 'POST',
      headers, port: u.port || 443, rejectUnauthorized: true,
    }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function main() {
  await mongoose.connect(buildUri(process.env.DB_URL));
  const gw = await mongoose.connection.db.collection('gateways').findOne({ type: 'orange_cm' });
  const creds = JSON.parse(decrypt(gw.credentials, process.env.CRYPT_KEY));
  await mongoose.disconnect();

  const tokenUrl = creds.ORANGE_TOKEN_URL;
  const basic = Buffer.from(`${creds.ORANGE_CLIENT_ID}:${creds.ORANGE_CLIENT_SECRET}`).toString('base64');

  console.log('Token URL:', tokenUrl);
  // 1) essai sans header Accept (comme mon service) 
  const r1 = await post(tokenUrl, {
    Authorization: `Basic ${basic}`,
    'Content-Type': 'application/x-www-form-urlencoded',
  }, 'grant_type=client_credentials').catch((e) => ({ error: e.message }));
  console.log('\n--- Réponse token (header standard) ---');
  console.log(r1.status ? `HTTP ${r1.status}` : `ERR ${r1.error}`);
  if (r1.body) console.log(String(r1.body).slice(0, 300));
}
main().catch((e) => { console.error('ERR', e.message); process.exit(1); });