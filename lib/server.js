import { createHash, timingSafeEqual } from 'node:crypto';
import { list } from '@vercel/blob';
import { unstable_cache } from 'next/cache';

export function checkPassword(given) {
  const want = process.env.ADMIN_PASSWORD;
  if (!want || typeof given !== 'string') return false;
  const h = (s) => createHash('sha256').update(s).digest();
  return timingSafeEqual(h(given), h(want));
}

export const projectTag = (slug) => `project:${slug}`;

// Clients poll this every few seconds. It is cached until a new version is published
// (revalidateTag), so polling costs no Blob operations, only cheap function calls.
export const getVersions = (slug) =>
  unstable_cache(
    async () => {
      const { blobs } = await list({ prefix: `projects/${slug}/versions/`, limit: 1000 });
      const versions = await Promise.all(
        blobs.map((b) => fetch(b.url, { cache: 'force-cache' }).then((r) => r.json()))
      );
      return versions.sort((a, b) => b.number - a.number);
    },
    ['versions', slug],
    { tags: [projectTag(slug)] }
  )();
