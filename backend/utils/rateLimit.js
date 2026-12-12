// Small in-memory per-key rate limiter (per process, resets on deploy). Keys whose hits have all aged out of the
// window are dropped on the next hit, so the map doesn't grow with every address ever seen.

function makeRateLimiter({ windowMs, max, now = () => Date.now() }) {
  const hits = new Map();

  function sweep(t) {
    for (const [key, list] of hits) {
      if (!list.length || t - list[list.length - 1] >= windowMs) hits.delete(key);
    }
  }

  const recent = (key, t) => (hits.get(key) || []).filter((x) => t - x < windowMs);

  /** Records a hit for `key`; true when this hit is over the limit. */
  function hit(key) {
    const t = now();
    sweep(t);
    const list = recent(key, t);
    list.push(t);
    hits.set(key, list);
    return list.length > max;
  }

  /** How long until `key` may try again: 0 while it has fewer than `max` hits in the window. */
  function waitMs(key) {
    const t = now();
    const list = recent(key, t);
    if (list.length < max) return 0;
    return windowMs - (t - list[list.length - max]);
  }

  /** Forgets `key` (e.g. after a successful login). */
  function clear(key) {
    hits.delete(key);
  }

  return { hit, waitMs, clear, size: () => hits.size };
}

module.exports = { makeRateLimiter };
