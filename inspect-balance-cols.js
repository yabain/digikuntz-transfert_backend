/* Explore les collections de solde/mouvements réellement présentes. */
require('dotenv').config();
const mongoose = require('mongoose');
function buildUri(raw) {
  const m = /^(mongodb\+srv:\/\/)([^:]+):([^@]+)@(.*)$/.exec(raw);
  if (m) return `${m[1]}${encodeURIComponent(m[2])}:${encodeURIComponent(m[3])}@${m[4]}`;
  return raw;
}
async function main() {
  await mongoose.connect(buildUri(process.env.DB_URL));
  const db = mongoose.connection.db;
  const cols = await db.listCollections().toArray();
  console.log('collections:', cols.map((c) => c.name).join(', '));
  const userId = '6973dd008d4b9ebd7cd86b9f';
  const txId = '6aff3f5e849c95d11bdb73f8';
  // Cherche les collections 'balance' ou similaires
  for (const c of cols) {
    const name = c.name;
    if (/balance|movement|wallet|account/i.test(name)) {
      const count = await db.collection(name).countDocuments({});
      console.log(`\n### collection ${name} (total ${count})`);
      // si a userId
      const byUser = await db.collection(name).findOne({ $or: [{ userId }, { receiverId: userId }] });
      if (byUser) console.log('  doc user:', JSON.stringify(byUser).slice(0, 300));
      const byTx = await db.collection(name).findOne({ $or: [{ transactionId: txId }, { txRef: { $regex: 'txOm' } }] });
      if (byTx) console.log('  doc etransaction:', JSON.stringify(byTx).slice(0, 300));
    }
  }
  await mongoose.disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });