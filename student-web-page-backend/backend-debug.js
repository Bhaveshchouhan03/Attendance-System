require('dotenv').config();
const dns = require('dns');
try {
  dns.setServers(['8.8.8.8', '8.8.4.4']);
} catch (e) {
  console.warn('Could not set custom DNS servers:', e);
}
const { MongoClient } = require('mongodb');

console.log('ENV MONGO_URI', !!process.env.MONGO_URI);
console.log('ENV MONGO_DB_NAME', process.env.MONGO_DB_NAME);
console.log('ENV ALLOW_INVALID', process.env.MONGO_TLS_ALLOW_INVALID_CERTS);

const uri = process.env.MONGO_URI;
const client = new MongoClient(uri, {
  tls: true,
  serverSelectionTimeoutMS: 10000,
  tlsAllowInvalidCertificates: process.env.MONGO_TLS_ALLOW_INVALID_CERTS === 'true',
});

client.connect()
  .then(() => {
    console.log('CONNECTED');
    return client.db(process.env.MONGO_DB_NAME).command({ ping: 1 });
  })
  .then((res) => {
    console.log('PING', res);
  })
  .catch((err) => {
    console.error('CONNECT ERROR', err);
  })
  .finally(() => client.close().then(() => process.exit(0)));
