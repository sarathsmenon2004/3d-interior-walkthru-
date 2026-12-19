import { handleUpload } from '@vercel/blob/client';
import { NextResponse } from 'next/server';
import { checkPassword } from '@/lib/server';
import { isModelPath } from '@/lib/validate';

// Hands the browser a short-lived token so large GLB files go straight to Blob storage
// (Vercel functions cap request bodies at 4.5 MB).
export async function POST(request) {
  try {
    const body = await request.json();
    const result = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        let password;
        try {
          ({ password } = JSON.parse(clientPayload || '{}'));
        } catch {}
        if (!checkPassword(password)) throw new Error('Wrong password.');
        if (!isModelPath(pathname)) throw new Error('Only .glb files can be uploaded.');
        return {
          allowedContentTypes: ['model/gltf-binary', 'application/octet-stream'],
          maximumSizeInBytes: 500 * 1024 * 1024,
          addRandomSuffix: true,
        };
      },
    });
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 400 });
  }
}
