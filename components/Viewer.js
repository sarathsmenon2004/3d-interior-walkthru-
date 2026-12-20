'use client';
import { useEffect, useRef, useState } from 'react';

const POLL_MS = 5000;

function ago(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function Viewer({ slug, title }) {
  const box = useRef(null);
  const engine = useRef(null);
  const shownUrl = useRef(null);
  const latestSeen = useRef(0);

  const [versions, setVersions] = useState(null); // null = first fetch pending
  const [pinned, setPinned] = useState(null); // version number the client chose, null = follow latest
  const [views, setViews] = useState([]);
  const [active, setActive] = useState(0);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [, tick] = useState(0);

  // Engine lifecycle
  useEffect(() => {
    let disposed = false;
    import('./engine').then(({ InteriorViewer }) => {
      if (disposed) return;
      try {
        engine.current = new InteriorViewer(box.current, {
          onViews: setViews,
          onProgress: setProgress,
          onLoaded: () => {
            setProgress(null);
            setError(null);
          },
          onError: (msg) => {
            setProgress(null);
            setError(msg);
          },
        });
        tick((n) => n + 1);
      } catch {
        setError('This browser cannot show 3D. Try a recent version of Chrome, Safari, Edge or Firefox.');
      }
    });
    return () => {
      disposed = true;
      engine.current?.dispose();
      engine.current = null;
    };
  }, []);

  // Poll for new versions while the tab is visible
  useEffect(() => {
    let timer;
    const poll = async () => {
      clearTimeout(timer);
      if (document.hidden) return;
      try {
        const res = await fetch(`/api/projects/${slug}`, { cache: 'no-store' });
        if (res.ok) {
          const { versions: v } = await res.json();
          setVersions(v);
        }
      } catch {}
      timer = setTimeout(poll, POLL_MS);
    };
    poll();
    document.addEventListener('visibilitychange', poll);
    const clock = setInterval(() => tick((n) => n + 1), 30000);
    return () => {
      clearTimeout(timer);
      clearInterval(clock);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [slug]);

  const latest = versions?.[0];
  const current = (pinned && versions?.find((v) => v.number === pinned)) || latest;

  // Load whichever version should be on screen
  useEffect(() => {
    if (!engine.current || !current || current.url === shownUrl.current) return;
    const isLiveUpdate = shownUrl.current !== null;
    shownUrl.current = current.url;
    setProgress(0);
    engine.current.load(current.url, { keepCamera: isLiveUpdate });
  }, [current, engine.current]);

  // Tell the client when a new version arrives
  useEffect(() => {
    if (!latest) return;
    if (latestSeen.current && latest.number > latestSeen.current) {
      setToast(
        pinned
          ? { text: `Version ${latest.number} is out.`, action: 'Show it' }
          : { text: `Updated to version ${latest.number}.`, note: latest.note }
      );
    }
    latestSeen.current = latest.number;
  }, [latest?.number]);

  useEffect(() => {
    if (!toast || toast.action) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const go = (i) => {
    setActive(i);
    engine.current?.goTo(i);
  };

  return (
    <main className="viewer">
      <div ref={box} className="stage" />

      <header className="bar top">
        <div className="titles">
          <h1>{title}</h1>
          {current && (
            <p className="meta">
              Version {current.number}, updated {ago(current.createdAt)}
              {!pinned && <span className="live" title="This page updates on its own">Live</span>}
            </p>
          )}
        </div>
        {versions?.length > 0 && (
          <button className="ghost" aria-expanded={historyOpen} onClick={() => setHistoryOpen((o) => !o)}>
            {historyOpen ? 'Close history' : 'History'}
          </button>
        )}
      </header>

      {versions && versions.length === 0 && (
        <div className="empty">
          <h2>Nothing to show yet</h2>
          <p>The first version will appear here as soon as it is published. You can keep this page open.</p>
        </div>
      )}

      {progress !== null && !error && (
        <div className="loading" role="status">
          <div className="track">
            <div className="fill" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
          <span>{progress >= 1 ? 'Preparing the rooms' : `Loading the model ${progress ? `${Math.round(progress * 100)}%` : ''}`}</span>
        </div>
      )}

      {error && (
        <div className="empty" role="alert">
          <p>{error}</p>
        </div>
      )}

      {views.length > 0 && (
        <nav className="bar bottom" aria-label="Views">
          <div className="views">
            {views.map((name, i) => (
              <button key={name + i} className={active === i ? 'view on' : 'view'} onClick={() => go(i)}>
                {name}
              </button>
            ))}
            <button className={active === 'overview' ? 'view on' : 'view'} onClick={() => go('overview')}>
              Overview
            </button>
          </div>
          <p className="hint">
            {active === 'overview'
              ? 'Drag to orbit, scroll to zoom'
              : 'Drag to look around. Walk with W A S D or the arrow keys, or scroll.'}
          </p>
        </nav>
      )}

      {historyOpen && versions && (
        <aside className="history" aria-label="Version history">
          <h2>History</h2>
          <ol>
            {versions.map((v) => (
              <li key={v.number}>
                <button
                  className={current?.number === v.number ? 'version on' : 'version'}
                  onClick={() => setPinned(v.number === latest.number ? null : v.number)}
                >
                  <span className="vnum">Version {v.number}</span>
                  <span className="vdate">{ago(v.createdAt)}</span>
                  {v.note && <span className="vnote">{v.note}</span>}
                </button>
              </li>
            ))}
          </ol>
          {pinned && (
            <button className="solid" onClick={() => setPinned(null)}>
              Back to the latest version
            </button>
          )}
        </aside>
      )}

      {toast && (
        <div className="toast" role="status">
          <div>
            <strong>{toast.text}</strong>
            {toast.note && <p>{toast.note}</p>}
          </div>
          {toast.action && (
            <button
              className="solid"
              onClick={() => {
                setPinned(null);
                setToast(null);
              }}
            >
              {toast.action}
            </button>
          )}
        </div>
      )}
    </main>
  );
}
