/* Vérifie les mouvements de solde associés à la transaction confirme (25 XAF). */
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
  const txId = '6aff3f5e849c95d11bdb73f8';
  const tx = await db.collection('transactions').findOne({ _id: new mongoose.Types.ObjectId(txId) });
  if (!tx) { console.log('transaction introuvable'); return; }
  console.log('transaction:', tx.transactionRef, '| status:', tx.status, '| commissionPayer:', tx.commissionPayer, '| paymentWithTaxes:', tx.paymentWithTaxes);

  // Mouvements de solde
  const movements = await db.collection('balancemovements')
    .find({ transactionId: txId }).toArray();
  console.log('\nmouvements de solde (balancemovements):');
  for (const m of movements) {
    console.log(`  ${m.type} ${m.amount} ${m.currency} | key=${m.key} | recipient=${m.userId || m.receiverId || ''}`);
  }

  // Movements si collection différente (system-balance)
  const sysMovements = await db.collection('systembalanacemovements').find({ transactionId: txId }).toArray().catch(() => []);
  if (sysMovements.length) {
    console.log('\nMouvements solde système:');
    for (const m of sysMovements) console.log(`  ${m.type} ${m.amount} ${m.currency}`);
  }

  // Solde de l'utilisateur
  const user = await db.collection('users').findOne({ _id: new mongoose.Types.ObjectId('6973dd008d4b9ebd7cd86b9f') });
  if (user) {
    console.log('\nuser balance:', user.balance, user.currency || 'XAF');
  }
  await mongoose.disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });