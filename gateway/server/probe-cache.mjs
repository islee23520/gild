export const createProbeCache = ({ maxEntries = 96 } = {}) => {
  const entries = new Map();
  const inFlight = new Map();

  const getOrLoad = (key, ttlMs, loader, { force = false } = {}) => {
    const now = Date.now();
    if (!force && ttlMs > 0) {
      const hit = entries.get(key);
      if (hit && now - hit.ts < ttlMs) {
        entries.delete(key);
        entries.set(key, hit);
        return Promise.resolve(hit.value);
      }
    }
    if (inFlight.has(key)) return inFlight.get(key);
    const pending = Promise.resolve()
      .then(loader)
      .then((value) => {
        if (ttlMs > 0) {
          entries.delete(key);
          entries.set(key, { ts: Date.now(), value });
          while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
        }
        return value;
      })
      .finally(() => {
        inFlight.delete(key);
      });
    inFlight.set(key, pending);
    return pending;
  };

  const invalidatePrefix = (prefix) => {
    for (const k of [...entries.keys()]) {
      if (k.startsWith(prefix)) entries.delete(k);
    }
  };

  const clear = () => entries.clear();

  return { getOrLoad, invalidatePrefix, clear };
};
