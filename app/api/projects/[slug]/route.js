import { head, put } from '@vercel/blob';
import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { checkPassword, getVersions, projectTag } from '@/lib/server';
import { isSlug, isProjectModelPath } from '@/lib/validate';

const noStore = { 'Cache-Control': 'no-store' };

export async function GET(_req, { params }) {
  const { slug } = await params;
  if (!isSlug(slug)) return NextResponse.json({ error: 'Unknown project.' }, { status: 404 });
  try {
    return NextResponse.json({ versions: await getVersions(slug) }, { headers: noStore });
  } catch (e) {
    return NextResponse.json({ error: 'Could not read versions.' }, { status: 500, headers: noStore });
  }
}

// Publish a new version after the GLB itself has been uploaded.
export async function POST(request, { params }) {
  const { slug } = await params;
  const { password, url, note, fileName } = await request.json().catch(() => ({}));
  if (!checkPassword(password)) return NextResponse.json({ error: 'Wrong password.' }, { status: 401 });
  if (!isSlug(slug) || typeof url !== 'string')
    return NextResponse.json({ error: 'Unknown project.' }, { status: 400 });
  // Ask our own store: a URL from anywhere else fails here.
  const blob = await head(url).catch((e) => ({ error: e.message }));
  if (blob.error) return NextResponse.json({ error: `Could not find the uploaded file: ${blob.error}` }, { status: 400 });
  if (!isProjectModelPath(blob.pathname, slug))
    return NextResponse.json({ error: 'That file does not belong to this project.' }, { status: 400 });
  if (new URL(blob.url).hostname.includes('.private.'))
    return NextResponse.json(
      { error: 'Your Blob store is Private, so clients could not load the model. In Vercel, create a new Blob store with Public access, connect it to this project, remove the old one, then redeploy.' },
      { status: 400 }
    );

  const existing = await getVersions(slug);
  const version = {
    number: (existing[0]?.number ?? 0) + 1,
    url: blob.url,
    note: String(note ?? '').slice(0, 2000),
    fileName: String(fileName ?? '').slice(0, 200),
    createdAt: Date.now(),
  };
  // Zero-padded so names sort, and allowOverwrite stays off so two publishes can't clobber each other.
  await put(`projects/${slug}/versions/${String(version.number).padStart(6, '0')}.json`, JSON.stringify(version), {
    access: 'public',
    contentType: 'application/json',
  });
  revalidateTag(projectTag(slug));
  return NextResponse.json({ version });
}
