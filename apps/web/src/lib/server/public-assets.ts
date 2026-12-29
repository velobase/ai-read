import 'server-only';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { PUBLIC_ASSET_ORIGIN } from '@/api-client/public-assets';

let storage: { client: S3Client; bucket: string } | undefined;

function r2() {
  if (storage) return storage;
  const {
    R2_ACCOUNT_ID: account,
    R2_ACCESS_KEY_ID: accessKeyId,
    R2_SECRET_ACCESS_KEY: secretAccessKey,
    R2_BUCKET: bucket,
  } = process.env;
  if (!account || !/^[0-9a-f]{32}$/.test(account) || !accessKeyId || !secretAccessKey || !bucket)
    throw new Error('Missing or invalid LeafRead R2 configuration');
  const client = new S3Client({
    region: 'auto',
    endpoint: `https://${account}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return (storage = { client, bucket });
}

export function publicAssetUrl(key: string) {
  const parts = key.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\')))
    throw new Error(`Invalid public object key: ${key}`);
  return `${PUBLIC_ASSET_ORIGIN}/${parts.map(encodeURIComponent).join('/')}`;
}

export async function putPublicAsset(
  key: string,
  body: Buffer,
  contentType: string,
  cacheControl: string,
) {
  const { client, bucket } = r2();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: cacheControl,
    }),
  );
}

export async function deletePublicAsset(key: string) {
  const { client, bucket } = r2();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}
