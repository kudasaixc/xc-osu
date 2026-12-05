// xc-osu! OPFS storage manager (xc softworks): offloads /xc/xc-osu/files/* from IDBFS/MEMFS to OPFS.
// Keeps beatmaps, skins, and replays on disk instead of JS RAM (saves 100-500+ MB and cuts syncfs to <10 ms).

export async function openOpfs() {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory || typeof Worker === 'undefined')
    return null;

  let worker;
  try {
    worker = new Worker(new URL('./xc-opfs-worker.js', import.meta.url), { type: 'module', name: 'xc-opfs' });
  } catch (e) {
    console.warn('[opfs] worker creation failed, falling back to IDBFS:', e);
    return null;
  }

  let nextId = 1;
  const pending = new Map();
  const index = new Map(); // relPath -> size
  let totalBytes = 0;
  const stats = { reads: 0, readBytes: 0, writes: 0, writeBytes: 0 };

  worker.onmessage = (e) => {
    const m = e.data;
    if (!m || !pending.has(m.id)) return;
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.ok) p.res(m);
    else p.rej(new Error(m.error || 'opfs error'));
  };
  worker.onerror = (e) => {
    console.warn('[opfs] worker error:', e?.message || e);
    for (const p of pending.values()) p.rej(new Error('opfs worker crashed'));
    pending.clear();
  };

  const call = (msg, transfer = []) => new Promise((res, rej) => {
    const id = nextId++;
    pending.set(id, { res, rej });
    worker.postMessage({ id, ...msg }, transfer);
  });

  try {
    const init = await Promise.race([
      call({ op: 'init' }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('opfs init timeout')), 8000)),
    ]);
    for (const [rel, sz] of init.entries) {
      index.set(rel, sz);
      totalBytes += sz;
    }
  } catch (e) {
    console.warn('[opfs] unavailable, falling back to IDBFS:', e?.message || e);
    try { worker.terminate(); } catch { }
    return null;
  }

  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');

  const api = {
    ready: true,
    get count() { return index.size; },
    get bytes() { return totalBytes; },
    exportIndexUtf8() {
      const lines = [];
      for (const [rel, sz] of index) lines.push(`${rel}\t${sz}`);
      return new TextEncoder().encode(lines.join('\n'));
    },
    async read(path, offset, length) {
      const rel = norm(path);
      const r = await call({ op: 'read', path: rel, offset, length });
      stats.reads++;
      stats.readBytes += r.buf?.byteLength || 0;
      return r.buf;
    },
    async write(path, buf) {
      const rel = norm(path);
      const len = buf.byteLength;
      await call({ op: 'write', path: rel, buf }, [buf]);
      const prev = index.get(rel) || 0;
      index.set(rel, len);
      totalBytes += len - prev;
      stats.writes++;
      stats.writeBytes += len;
    },
    async remove(path) {
      const rel = norm(path);
      await call({ op: 'remove', path: rel });
      const prev = index.get(rel);
      if (prev != null) { index.delete(rel); totalBytes -= prev; }
    },
    async move(from, to) {
      const a = norm(from), b = norm(to);
      await call({ op: 'move', from: a, to: b });
      const sz = index.get(a);
      if (sz != null) {
        const prevB = index.get(b) || 0;
        index.delete(a);
        index.set(b, sz);
        totalBytes -= prevB;
      }
    },
    /** One-time transparent migration of existing /xc/xc-osu/files/* entries out of IDBFS/MEMFS into OPFS. */
    async migrateFromIdbfs(FS, rootDir) {
      const found = [];
      const dirs = [];
      const walk = (abs, relPrefix) => {
        let names;
        try { names = FS.readdir(abs); } catch { return; }
        for (const n of names) {
          if (n === '.' || n === '..') continue;
          const full = abs + '/' + n;
          const rel = relPrefix ? relPrefix + '/' + n : n;
          let st;
          try { st = FS.stat(full); } catch { continue; }
          if (FS.isDir(st.mode)) { dirs.push(full); walk(full, rel); }
          else if (FS.isFile(st.mode)) found.push({ full, rel, size: st.size });
        }
      };
      walk(rootDir, '');
      if (!found.length) return { migrated: 0, bytes: 0 };

      let migrated = 0, bytes = 0;
      for (const f of found) {
        try {
          if (index.get(f.rel) !== f.size) {
            const data = FS.readFile(f.full);
            // Copy into fresh ArrayBuffer so we can transfer it to the OPFS worker safely.
            const copy = new Uint8Array(data.byteLength);
            copy.set(data);
            await api.write(f.rel, copy.buffer);
          }
          FS.unlink(f.full);
          migrated++;
          bytes += f.size;
        } catch (e) {
          console.warn('[opfs] migration failed for ' + f.rel + ':', e);
        }
      }
      // Remove now-empty subdirectories from MEMFS (deepest first).
      for (let i = dirs.length - 1; i >= 0; i--) {
        try { FS.rmdir(dirs[i]); } catch { }
      }
      return { migrated, bytes };
    },
    getStats() {
      return { files: index.size, mb: Math.round(totalBytes / 1048576), reads: stats.reads, writes: stats.writes };
    },
  };

  return api;
}
