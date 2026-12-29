import 'server-only';
import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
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

// Admin-managed media is disjoint from application code and catalog publications.
const mediaPattern = /^media\/[a-f0-9]{64}\.(jpg|png|webp|gif|mp4|webm|mp3|m4a|ogg|wav)$/;

export function mediaKey(url: unknown) {
  if (typeof url !== 'string') return null;
  const key = url.slice(PUBLIC_ASSET_ORIGIN.length + 1);
  return mediaPattern.test(key) && publicAssetUrl(key) === url ? key : null;
}

export async function listPublicMedia(cursor?: string) {
  const { client, bucket } = r2();
  const page = await client.send(
    new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: 'media/',
      MaxKeys: 40,
      ContinuationToken: cursor,
    }),
  );
  const items = (page.Contents ?? []).flatMap(({ Key, Size, LastModified }) =>
    Key && mediaPattern.test(Key) && LastModified && Size !== undefined
      ? [{ url: publicAssetUrl(Key), byteLength: Size, uploadedAt: LastModified.toISOString() }]
      : [],
  );
  return { items, next: page.NextContinuationToken };
}
