// Shared by the API routes and the admin page. Pure functions, so they are testable.
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

export const isSlug = (s) => typeof s === 'string' && SLUG_RE.test(s);

// Where an upload for a project may land.
export const isModelPath = (pathname) =>
  /^projects\/[a-z0-9][a-z0-9-]{0,47}\/models\/[A-Za-z0-9._-]{1,120}\.glb$/.test(pathname);

// The model URL a version points at must be a file of this project in our own Blob store.
export function isProjectModelUrl(url, slug) {
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      u.hostname.endsWith('.public.blob.vercel-storage.com') &&
      u.pathname.startsWith(`/projects/${slug}/models/`) &&
      u.pathname.endsWith('.glb')
    );
  } catch {
    return false;
  }
}

export const toSlug = (s) =>
  s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);

export const safeFileName = (name) =>
  (name.replace(/\.glb$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 100) || 'model') + '.glb';
