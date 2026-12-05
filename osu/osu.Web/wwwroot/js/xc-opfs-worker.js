// xc-osu! OPFS worker (xc softworks): performs off-UI-thread Origin Private File System I/O
// for content-addressed game files (/xc/xc-osu/files/*).
// Uses flat URI-encoded filenames inside a single OPFS directory ("xc-files") for O(1) lookup,
// createSyncAccessHandle() for writes (supported in Chromium, Firefox, Safari/WebKit), and
// Blob.slice().arrayBuffer() for lock-free concurrent reads.

let dir = null;
const locks = new Map(); // key -> Promise chain (serializes writes/deletes per key)

function enqueue(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.then(() => { if (locks.get(key) === tail) locks.delete(key); },
                         () => { if (locks.get(key) === tail) locks.delete(key); });
  locks.set(key, tail);
  return next;
}

async function ensureDir() {
  if (dir) return dir;
  const root = await navigator.storage.getDirectory();
  dir = await root.getDirectoryHandle('xc-files', { create: true });
  return dir;
}

async function writeKey(key, buf) {
  const d = await ensureDir();
  const fh = await d.getFileHandle(key, { create: true });
  if (typeof fh.createSyncAccessHandle === 'function') {
    const h = await fh.createSyncAccessHandle();
    try {
      h.truncate(0);
      if (buf.byteLength > 0) h.write(new Uint8Array(buf), { at: 0 });
      h.flush();
    } finally {
      h.close();
    }
  } else if (typeof fh.createWritable === 'function') {
    const w = await fh.createWritable();
    await w.write(buf);
    await w.close();
  } else {
    throw new Error('OPFS write API unavailable');
  }
}

async function readKey(key, offset, length) {
  const d = await ensureDir();
  const fh = await d.getFileHandle(key);
  const file = await fh.getFile();
  const slice = (offset === 0 && length >= file.size) ? file : file.slice(offset, offset + length);
  return slice.arrayBuffer();
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (!msg || !msg.op) return;
  const { id, op } = msg;
  try {
    if (op === 'init') {
      const d = await ensureDir();
      // Smoke-test write API availability on an ephemeral probe file (some private modes allow getDirectory but reject sync handles).
      const probeKey = '.xc-probe';
      await writeKey(probeKey, new ArrayBuffer(0));
      try { await d.removeEntry(probeKey); } catch { }
      const entries = [];
      for await (const [name, handle] of d.entries()) {
        if (handle.kind !== 'file' || name === probeKey) continue;
        try {
          const f = await handle.getFile();
          entries.push([decodeURIComponent(name), f.size]);
        } catch { }
      }
      self.postMessage({ id, ok: true, entries });
      return;
    }

    if (op === 'read') {
      const key = encodeURIComponent(msg.path);
      // Wait for any in-flight write to the same key before reading.
      const pending = locks.get(key);
      if (pending) await pending;
      const buf = await readKey(key, msg.offset | 0, msg.length | 0);
      self.postMessage({ id, ok: true, buf }, [buf]);
      return;
    }

    if (op === 'write') {
      const key = encodeURIComponent(msg.path);
      await enqueue(key, () => writeKey(key, msg.buf));
      self.postMessage({ id, ok: true });
      return;
    }

    if (op === 'remove') {
      const key = encodeURIComponent(msg.path);
      await enqueue(key, async () => {
        const d = await ensureDir();
        try { await d.removeEntry(key); } catch (err) { if (err?.name !== 'NotFoundError') throw err; }
      });
      self.postMessage({ id, ok: true });
      return;
    }

    if (op === 'move') {
      const srcKey = encodeURIComponent(msg.from);
      const dstKey = encodeURIComponent(msg.to);
      await enqueue(srcKey, async () => {
        const buf = await readKey(srcKey, 0, Number.MAX_SAFE_INTEGER);
        await enqueue(dstKey, () => writeKey(dstKey, buf));
        const d = await ensureDir();
        try { await d.removeEntry(srcKey); } catch { }
      });
      self.postMessage({ id, ok: true });
      return;
    }

    self.postMessage({ id, ok: false, error: 'unknown op: ' + op });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
