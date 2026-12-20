import { NextResponse } from 'next/server';
import { checkPassword } from '@/lib/server';

// Lets the admin page say exactly what is wrong before an upload is tried.
export async function POST(request) {
  const { password } = await request.json().catch(() => ({}));
  if (!process.env.ADMIN_PASSWORD)
    return NextResponse.json({ error: 'ADMIN_PASSWORD is not set in Vercel. Add it under Settings, Environment Variables, then redeploy.' }, { status: 500 });
  if (!checkPassword(password)) return NextResponse.json({ error: 'Wrong password. Use the ADMIN_PASSWORD you set in Vercel.' }, { status: 401 });
  if (!process.env.BLOB_READ_WRITE_TOKEN && !process.env.BLOB_STORE_ID)
    return NextResponse.json({ error: 'No Blob storage connected. In Vercel open Storage, create a Blob store, connect it to this project, then redeploy.' }, { status: 500 });
  return NextResponse.json({ ok: true });
}
