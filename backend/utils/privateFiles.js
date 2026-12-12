// Customer documents in the uploads bucket open through short-lived signed links,
// handed out only to logged-in users (POST /api/files/signed-urls). A signed link
// stops working after 10 minutes, so a forwarded or leaked link is useless.
// Other folders (product pictures, logos, blog images…) stay public.

const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const PRIVATE_FOLDERS = ['lead-documents', 'receipts', 'bank-docs', 'support-files'];
const EXPIRES_IN = 10 * 60; // seconds

// Stored names are plain basenames (random hex + extension): no slashes, no "..".
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;

const isAllowed = (folder, name) =>
  PRIVATE_FOLDERS.includes(folder) && typeof name === 'string' && NAME.test(name) && !name.includes('..');

let client = null;
const s3 = () => {
  if (!client) {
    client = new S3Client({
      region: process.env.AWS_REGION || 'us-east-1',
      credentials: { accessKeyId: process.env.ACCESS_KEY, secretAccessKey: process.env.SECRET_ACCESS },
    });
  }
  return client;
};

// Tests pass a client with fake keys (signing happens offline).
const setClient = (c) => { client = c; };

const signedUrl = (folder, name) => getSignedUrl(
  s3(),
  new GetObjectCommand({ Bucket: process.env.AWS_S3_BUCKET || 'mysilah', Key: `${folder}/${name}` }),
  { expiresIn: EXPIRES_IN },
);

module.exports = { PRIVATE_FOLDERS, EXPIRES_IN, isAllowed, signedUrl, setClient };
