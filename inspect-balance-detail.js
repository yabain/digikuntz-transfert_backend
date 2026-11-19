/* Inspecte le schéma de 'balances' et 'balance_movements'. */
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
  const userId = '6973dd008d4b9ebd7cd86b9f';
  const uId = new mongoose.Types.ObjectId(userId);
  const txId = '6aff3f5e849c95d11bdb73f8';
  const tId = new mongoose.Types.ObjectId(txId);

  const bal = await db.collection('balances').findOne({ $or: [{ userId: uId }, { user: uId }, { _id: uId }] });
  console.log('balance doc (schema sample):');
  const sample = await db.collection('balances').findOne({});
  console.log('  sample keys:', sample ? Object.keys(sample).join(',') : 'vide');
  console.log('  bal user:', bal ? JSON.stringify(bal).slice(0, 300) : 'introuvable par userId');

  const mov = await db.collection('balance_movements').find({ $or: [{ transactionId: tId }, { transactionId: txId }] }).toArray();
  console.log('\nmouvements pour la transaction 25XAF:', mov.length);
  for (const m of mov) console.log(' ', JSON.stringify(m).slice(0, 250));

  const allTxMov = await db.collection('balance_movements').find({ $or: [{ userId: uId }, { user: uId }] }).sort({ createdAt: -1 }).limit(5).toArray();
  console.log('\n5 derniers mouvements du user:');
  for (const m of allTxMov) console.log(' ', JSON.stringify(m).slice(0, 250));
  await mongoose.disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });