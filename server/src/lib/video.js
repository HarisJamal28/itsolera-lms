/** Accepts YouTube / Vimeo links only. Returns { provider, videoId, hash? } or null. */
export function parseVideoUrl(input) {
  let u;
  try { u = new URL(input); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const yt = /^[\w-]{11}$/;

  if (host === 'youtu.be') {
    const id = u.pathname.slice(1).split('/')[0];
    return yt.test(id) ? { provider: 'youtube', videoId: id } : null;
  }
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') {
      const id = u.searchParams.get('v');
      return id && yt.test(id) ? { provider: 'youtube', videoId: id } : null;
    }
    const m = u.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]{11})(?:$|[/?])/);
    return m ? { provider: 'youtube', videoId: m[1] } : null;
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const m = u.pathname.match(/^\/(?:video\/)?(\d{6,12})(?:\/([a-f0-9]{6,16}))?\/?$/);
    if (!m) return null;
    const hash = m[2] ?? u.searchParams.get('h');
    return { provider: 'vimeo', videoId: m[1], ...(hash ? { hash } : {}) };
  }
  return null;
}
