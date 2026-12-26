import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import path from 'node:path';
import { jsonResponse, requireAdmin } from './_auth.js';

const CONTENT_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
};

function sanitizeKey(raw: string): string | null {
  const key = raw.trim();
  if (!key || key.startsWith('/') || key.includes('..') || key.includes('\\')) {
    return null;
  }
  return key;
}

export async function GET(request: Request): Promise<Response> {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;

  try {
    const url = new URL(request.url);
    const rawKey = url.searchParams.get('key') ?? '';
    const key = sanitizeKey(rawKey);
    if (!key) {
      return jsonResponse({ error: 'A valid object key is required.' }, 400);
    }

    const accountId = (process.env['R2_ACCOUNT_ID'] ?? '').trim();
    const accessKeyId = (process.env['R2_ACCESS_KEY_ID'] ?? '').trim();
    const secretAccessKey = (process.env['R2_SECRET_ACCESS_KEY'] ?? '').trim();
    const bucketName = (process.env['R2_BUCKET_NAME'] ?? 'wst-archive').trim();

    const missing = [
      !accountId && 'R2_ACCOUNT_ID',
      !accessKeyId && 'R2_ACCESS_KEY_ID',
      !secretAccessKey && 'R2_SECRET_ACCESS_KEY',
    ].filter(Boolean);

    if (missing.length > 0) {
      console.error('Missing R2 environment variables:', missing.join(', '));
      return jsonResponse(
        { error: `R2 storage is not configured (${missing.join(', ')} missing).` },
        500
      );
    }

    if (!/^[a-f0-9]{32}$/i.test(accountId)) {
      console.error('Invalid R2_ACCOUNT_ID format');
      return jsonResponse(
        {
          error:
            'R2_ACCOUNT_ID in Vercel must be your 32-character Cloudflare Account ID (not a cfat_ API token).',
        },
        500
      );
    }

    const s3 = new S3Client({
      region: 'auto',
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      forcePathStyle: true,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
    });

    const download = url.searchParams.get('download') === '1';
    const shouldRedirect = url.searchParams.get('redirect') === '1';
    const ext = path.extname(key).toLowerCase();
    const fileName = path.basename(key).replace(/["\r\n]/g, '');

    const command = new GetObjectCommand({
      Bucket: bucketName,
      Key: key,
      ResponseContentDisposition: `${download ? 'attachment' : 'inline'}; filename="${fileName}"`,
      ...(CONTENT_TYPES[ext] ? { ResponseContentType: CONTENT_TYPES[ext] } : {}),
    });

    const expiresIn = 900; // 15 minutes
    const signedUrl = await getSignedUrl(s3, command, { expiresIn });

    if (shouldRedirect) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: signedUrl,
          'Cache-Control': 'private, no-store',
        },
      });
    }

    return jsonResponse({ url: signedUrl, expiresIn, key });
  } catch (err) {
    console.error('Archive file presign error:', err);
    return jsonResponse({ error: 'Failed to generate file access URL.' }, 500);
  }
}
