/* Test token Orange avec le CA DigiCert ajouté (comme le service le fait
 * désormais). Débogue la connexion TLS + l'obtention du token. */
require('dotenv').config();
const https = require('https');
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const mongoose = require('mongoose');
const crypto = require('crypto');

function buildUri(raw) {
  const m = /^(mongodb\+srv:\/\/)([^:]+):([^@]+)@(.*)$/.exec(raw);
  if (m) return `${m[1]}${encodeURIComponent(m[2])}:${encodeURIComponent(m[3])}@${m[4]}`;
  return raw;
}
function decrypt(payload, passphrase) {
  const parts = String(payload).split(':');
  const key = crypto.pbkdf2Sync(passphrase, Buffer.from(parts[0], 'base64'), 100000, 32, 'sha256');
  const d = crypto.createDecipheriv('aes-256-cbc', key, Buffer.from(parts[1], 'base64'));
  return Buffer.concat([d.update(Buffer.from(parts[2], 'base64')), d.final()]).toString('utf8');
}

// Charger le CA embarqué
const bundle = path.resolve('certs/digicert-global-g2-tls-rsa-sha256-2020-ca1.pem');
const ca = fs.existsSync(bundle) ? fs.readFileSync(bundle, 'utf8') : null;
console.log('CA embarqué:', ca ? 'chargé (' + bundle + ')' : 'INTROUVABLE');

const agent = new https.Agent({ ca: ca ? [...tls.rootCertificates, ca] : tls.rootCertificates, keepAlive: true });

function post(url, agent, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname, path: u.pathname, method: 'POST', agent,
      headers, rejectUnauthorized: true,
    }, (res) => { let d=''; res.on('data',(c)=>d+=c); res.on('end',()=>resolve({status:res.statusCode, body:d})); });
    req.on('error', reject);
    req.write(body); req.end();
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

  const r = await post(tokenUrl, agent, {
    Authorization: `Basic ${basic}`,
    'Content-Type': 'application/x-www-form-urlencoded',
  }, 'grant_type=client_credentials').catch((e) => ({ status: 'ERR', body: e.message }));
  console.log(`\nHTTP ${r.status}`);
  console.log(String(r.body).slice(0, 400));
}
main().catch((e) => { console.error('ERR', e.message); process.exit(1); });