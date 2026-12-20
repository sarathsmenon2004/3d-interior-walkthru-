import { issueSignedToken } from '@vercel/blob';
import { handleUploadPresigned } from '@vercel/blob/client';
import { NextResponse } from 'next/server';
import { checkPassword } from '@/lib/server';
import { isModelPath } from '@/lib/validate';

const limits = { allowedContentTypes: ['model/gltf-binary', 'application/octet-stream'], maximumSizeInBytes: 500 * 1024 * 1024 };

// Hands the browser a short-lived presigned URL so large GLB files go straight to Blob storage
// (Vercel functions cap request bodies at 4.5 MB). Works with the store's OIDC connection
// (BLOB_STORE_ID) as well as a BLOB_READ_WRITE_TOKEN.
export async function POST(request) {
  try {
    const body = await request.json();
    const result = await handleUploadPresigned({
      body,
      request,
      getSignedToken: async (pathname, clientPayload) => {
        let password;
        try {
          ({ password } = JSON.parse(clientPayload || '{}'));
        } catch {}
        if (!checkPassword(password)) throw new Error('Wrong password.');
        if (!isModelPath(pathname)) throw new Error('Only .glb files can be uploaded.');
        const token = await issueSignedToken({ pathname, operations: ['put'], ...limits });
        return { token, urlOptions: { ...limits, addRandomSuffix: true } };
      },
    });
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 400 });
  }
}
