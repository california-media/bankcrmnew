import { useEffect, useMemo, useState } from 'react';
import { fetchSignedUrls, REFRESH_MS } from '../utils/privateFiles';
import { postSignedUrls } from '../utils/privateFileLinks';

const NONE = {};

// Signed links for showing customer documents inline (picture previews):
// { "<folder>/<name>": url }, refreshed before they run out.
export default function usePrivateFileUrls(files) {
  const key = JSON.stringify((files || []).filter((f) => f?.name).map((f) => [f.folder, f.name]));
  const list = useMemo(() => JSON.parse(key).map(([folder, name]) => ({ folder, name })), [key]);
  const [urls, setUrls] = useState(NONE);
  useEffect(() => {
    if (!list.length) return undefined;
    let alive = true;
    const load = () => fetchSignedUrls(list, postSignedUrls).then((u) => { if (alive) setUrls(u); }).catch(() => {});
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [list]);
  return list.length ? urls : NONE;
}
