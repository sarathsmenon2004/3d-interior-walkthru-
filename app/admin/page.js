'use client';
import { upload } from '@vercel/blob/client';
import { useEffect, useState } from 'react';
import { isSlug, safeFileName, toSlug } from '@/lib/validate';

const store = {
  get: (k) => {
    try {
      return localStorage.getItem(k) || '';
    } catch {
      return '';
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch {}
  },
};

export default function Admin() {
  const [password, setPassword] = useState('');
  const [project, setProject] = useState('');
  const [file, setFile] = useState(null);
  const [note, setNote] = useState('');
  const [pct, setPct] = useState(null);
  const [status, setStatus] = useState(null); // {kind: 'ok'|'error', text}
  const [versions, setVersions] = useState([]);
  const [copied, setCopied] = useState(false);

  useEffect(() => setProject(store.get('lastProject')), []);

  const slug = toSlug(project);
  const shareUrl = typeof window !== 'undefined' && slug ? `${window.location.origin}/p/${slug}` : '';

  useEffect(() => {
    if (!isSlug(slug)) return setVersions([]);
    const t = setTimeout(() => {
      fetch(`/api/projects/${slug}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : { versions: [] }))
        .then((d) => setVersions(d.versions || []))
        .catch(() => setVersions([]));
    }, 300);
    return () => clearTimeout(t);
  }, [slug]);

  async function publish(e) {
    e.preventDefault();
    setStatus(null);
    if (!isSlug(slug)) return setStatus({ kind: 'error', text: 'Give the project a name with letters or numbers.' });
    if (!file || !/\.glb$/i.test(file.name))
      return setStatus({ kind: 'error', text: 'Choose a .glb file. In Blender: File, Export, glTF 2.0, format glTF Binary.' });

    try {
      setPct(0);
      const check = await fetch('/api/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (!check.ok) throw new Error((await check.json().catch(() => ({}))).error || `Server error ${check.status}`);
      const blob = await upload(`projects/${slug}/models/${safeFileName(file.name)}`, file, {
        access: 'public',
        handleUploadUrl: '/api/upload',
        clientPayload: JSON.stringify({ password }),
        contentType: 'model/gltf-binary',
        multipart: file.size > 20 * 1024 * 1024,
        onUploadProgress: ({ percentage }) => setPct(percentage),
      });
      const res = await fetch(`/api/projects/${slug}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, url: blob.url, note, fileName: file.name }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      store.set('lastProject', project);
      setVersions((v) => [data.version, ...v]);
      setNote('');
      setFile(null);
      e.target.reset();
      setStatus({ kind: 'ok', text: `Published version ${data.version.number}. Anyone with the link sees it within a few seconds.` });
    } catch (err) {
      const msg = String(err.message || err);
      setStatus({ kind: 'error', text: msg.startsWith('Vercel Blob') ? `Upload failed: ${msg}` : msg });
    } finally {
      setPct(null);
    }
  }

  return (
    <main className="admin">
      <h1>Publish a version</h1>
      <p className="lede">Upload a .glb export of your interior. Clients who have the link open see the change without refreshing.</p>

      <form onSubmit={publish} className="form">
        <label>
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>

        <label>
          Project
          <input value={project} onChange={(e) => setProject(e.target.value)} placeholder="Sharma villa" required />
          {slug && <span className="help">Client link: /p/{slug}</span>}
        </label>

        <label>
          Model file (.glb)
          <input type="file" accept=".glb,model/gltf-binary" onChange={(e) => setFile(e.target.files?.[0] || null)} required />
          {file && <span className="help">{(file.size / 1024 / 1024).toFixed(1)} MB</span>}
        </label>

        <label>
          What changed
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Swapped the sofa for the green velvet one, warmer lights in the bedroom" />
          <span className="help">Clients see this note when the update arrives.</span>
        </label>

        <button className="solid" disabled={pct !== null}>
          {pct !== null ? `Uploading ${Math.round(pct)}%` : 'Publish version'}
        </button>
        {pct !== null && (
          <div className="track">
            <div className="fill" style={{ width: `${pct}%` }} />
          </div>
        )}
        {status && (
          <p className={status.kind === 'ok' ? 'status ok' : 'status error'} role={status.kind === 'ok' ? 'status' : 'alert'}>
            {status.text}
          </p>
        )}
      </form>

      {isSlug(slug) && (
        <section className="share">
          <h2>Client link</h2>
          <div className="row">
            <code>{shareUrl}</code>
            <button
              className="ghost"
              type="button"
              onClick={() => navigator.clipboard?.writeText(shareUrl).then(() => setCopied(true), () => {})}
            >
              {copied ? 'Copied' : 'Copy link'}
            </button>
            <a className="ghost" href={`/p/${slug}`} target="_blank" rel="noreferrer">
              Open
            </a>
          </div>

          {versions.length > 0 && (
            <>
              <h2>Published versions</h2>
              <ol className="list">
                {versions.map((v) => (
                  <li key={v.number}>
                    <strong>Version {v.number}</strong> {new Date(v.createdAt).toLocaleString()}
                    {v.note && <p>{v.note}</p>}
                  </li>
                ))}
              </ol>
            </>
          )}
        </section>
      )}
    </main>
  );
}
