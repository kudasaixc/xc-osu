// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.
// xc-osu! web port (xc softworks): OPFS-backed Storage for content-addressed user files (/xc/xc-osu/files).
// Keeps 100-500+ MB of beatmaps, skins, and replays out of IDBFS/MEMFS JS RAM and eliminates multi-hundred-ms syncfs stalls.

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using osu.Framework.Logging;

namespace osu.Framework.Platform.Web
{
    internal sealed unsafe class WebOpfsStorage : Storage
    {
        private const string lib = "xcweb";
        private const long direct_native_limit = 16 * 1024 * 1024; // <= 16 MB read into NativeBufferStream (zero managed bytes + zero-copy Stbi)
        private const int page_size = 256 * 1024;

        [DllImport(lib)] private static extern int xc_opfs_available();
        [DllImport(lib)] private static extern int xc_opfs_list(out IntPtr outPtr);
        [DllImport(lib)] private static extern int xc_opfs_read(IntPtr pathUtf8, int offset, int length, byte* dst);
        [DllImport(lib)] private static extern int xc_opfs_write(IntPtr pathUtf8, byte* src, int length);
        [DllImport(lib)] private static extern int xc_opfs_delete(IntPtr pathUtf8);
        [DllImport(lib)] private static extern int xc_opfs_move(IntPtr fromUtf8, IntPtr toUtf8);
        [DllImport(lib)] private static extern void xc_free(IntPtr p);

        private static readonly ConcurrentDictionary<string, WebOpfsStorage> instances = new ConcurrentDictionary<string, WebOpfsStorage>(StringComparer.Ordinal);

        private readonly GameHost? host;
        private readonly string normalizedBase;
        private readonly ConcurrentDictionary<string, long> index = new ConcurrentDictionary<string, long>(StringComparer.Ordinal);

        public static bool IsAvailable => OperatingSystem.IsBrowser()
                                          && Environment.GetEnvironmentVariable("XC_OPFS") != "0"
                                          && xc_opfs_available() != 0;

        public static WebOpfsStorage GetOrCreate(string path, GameHost? host = null)
        {
            string key = Path.GetFullPath(path).Replace('\\', '/').TrimEnd('/');
            return instances.GetOrAdd(key, k => new WebOpfsStorage(k, host));
        }

        private WebOpfsStorage(string path, GameHost? host = null)
            : base(path)
        {
            this.host = host;
            normalizedBase = Path.GetFullPath(BasePath).Replace('\\', '/').TrimEnd('/');
            loadIndex();
        }

        private void loadIndex()
        {
            int len = xc_opfs_list(out IntPtr ptr);
            if (len <= 0 || ptr == IntPtr.Zero)
            {
                if (ptr != IntPtr.Zero)
                    xc_free(ptr);
                Logger.Log($"opfs: mounted at {normalizedBase} (0 files, rc={len})");
                return;
            }

            try
            {
                string text = Encoding.UTF8.GetString((byte*)ptr, len);
                foreach (string line in text.Split('\n', StringSplitOptions.RemoveEmptyEntries))
                {
                    int tab = line.IndexOf('\t');
                    if (tab <= 0)
                        continue;

                    string rel = normalizeRel(line.Substring(0, tab));
                    if (long.TryParse(line.AsSpan(tab + 1), out long size) && rel.Length > 0)
                        index[rel] = size;
                }
            }
            finally
            {
                xc_free(ptr);
            }

            Logger.Log($"opfs: mounted at {normalizedBase} ({index.Count} files indexed)");
        }

        private string normalizeRel(string path)
        {
            if (string.IsNullOrEmpty(path))
                return string.Empty;

            string p = path.Replace('\\', '/');

            // Callers like RealmArchiveModelImporter pass back a full path produced by GetFullPath().
            if (p.StartsWith(normalizedBase, StringComparison.Ordinal))
                p = p.Substring(normalizedBase.Length);

            p = p.Trim('/');
            if (p == ".")
                return string.Empty;

            if (p.Contains("..", StringComparison.Ordinal))
                throw new ArgumentException($"\"{path}\" traverses outside of \"{normalizedBase}\" and is probably malformed");

            return p;
        }

        public override string GetFullPath(string path, bool createIfNotExisting = false)
        {
            string rel = normalizeRel(path);
            return rel.Length == 0 ? normalizedBase : normalizedBase + "/" + rel;
        }

        public override bool Exists(string path) => index.ContainsKey(normalizeRel(path));

        public override bool ExistsDirectory(string path)
        {
            string rel = normalizeRel(path);
            if (rel.Length == 0)
                return true;

            string prefix = rel + "/";
            foreach (string key in index.Keys)
            {
                if (key.StartsWith(prefix, StringComparison.Ordinal))
                    return true;
            }

            return false;
        }

        public override void Delete(string path)
        {
            string rel = normalizeRel(path);
            if (rel.Length == 0)
                return;

            index.TryRemove(rel, out _);
            IntPtr p = Marshal.StringToCoTaskMemUTF8(rel);
            try { xc_opfs_delete(p); }
            finally { Marshal.FreeCoTaskMem(p); }
        }

        public override void DeleteDirectory(string path)
        {
            string rel = normalizeRel(path);
            string prefix = rel.Length == 0 ? string.Empty : rel + "/";

            foreach (string key in index.Keys.ToArray())
            {
                if (prefix.Length == 0 || key.StartsWith(prefix, StringComparison.Ordinal))
                    Delete(key);
            }
        }

        public override void Move(string from, string to)
        {
            string src = normalizeRel(from);
            string dst = normalizeRel(to);
            if (src.Length == 0 || dst.Length == 0)
                return;

            IntPtr fp = Marshal.StringToCoTaskMemUTF8(src);
            IntPtr tp = Marshal.StringToCoTaskMemUTF8(dst);

            try
            {
                int rc = xc_opfs_move(fp, tp);
                if (rc != 0)
                    throw new IOException($"OPFS move failed ({rc}): {src} -> {dst}");
            }
            finally
            {
                Marshal.FreeCoTaskMem(fp);
                Marshal.FreeCoTaskMem(tp);
            }

            if (index.TryRemove(src, out long size))
                index[dst] = size;
        }

        public override IEnumerable<string> GetDirectories(string path)
        {
            string rel = normalizeRel(path);
            string prefix = rel.Length == 0 ? string.Empty : rel + "/";
            var dirs = new HashSet<string>(StringComparer.Ordinal);

            foreach (string key in index.Keys)
            {
                if (prefix.Length > 0 && !key.StartsWith(prefix, StringComparison.Ordinal))
                    continue;

                int slash = key.IndexOf('/', prefix.Length);
                if (slash > prefix.Length)
                    dirs.Add(key.Substring(0, slash));
            }

            return dirs;
        }

        public override IEnumerable<string> GetFiles(string path, string pattern = "*")
        {
            string rel = normalizeRel(path);
            string prefix = rel.Length == 0 ? string.Empty : rel + "/";
            var results = new List<string>();

            foreach (string key in index.Keys)
            {
                if (prefix.Length > 0 && !key.StartsWith(prefix, StringComparison.Ordinal))
                    continue;

                // Match direct children only (matches Directory.GetFiles semantics).
                if (key.IndexOf('/', prefix.Length) >= 0)
                    continue;

                string fileName = key.Substring(prefix.Length);
                if (matchesPattern(fileName, pattern))
                    results.Add(key);
            }

            return results;
        }

        private static bool matchesPattern(string name, string pattern)
        {
            if (string.IsNullOrEmpty(pattern) || pattern == "*" || pattern == "*.*")
                return true;

            if (pattern.StartsWith('*') && pattern.IndexOf('*', 1) < 0)
                return name.EndsWith(pattern.AsSpan(1), StringComparison.OrdinalIgnoreCase);

            if (pattern.EndsWith('*') && pattern.IndexOf('*') == pattern.Length - 1)
                return name.StartsWith(pattern.AsSpan(0, pattern.Length - 1), StringComparison.OrdinalIgnoreCase);

            return string.Equals(name, pattern, StringComparison.OrdinalIgnoreCase);
        }

        public override Stream CreateFileSafely(string path)
        {
            string rel = normalizeRel(path);
            return new OpfsWriteStream(this, rel);
        }

        public override Stream? GetStream(string path, FileAccess access = FileAccess.Read, FileMode mode = FileMode.OpenOrCreate)
        {
            string rel = normalizeRel(path);
            ArgumentException.ThrowIfNullOrEmpty(rel);

            if (access == FileAccess.Read)
            {
                if (!index.TryGetValue(rel, out long size))
                    return null;

                if (size == 0)
                    return new MemoryStream(Array.Empty<byte>(), writable: false);

                if (size <= direct_native_limit)
                {
                    byte* buf = (byte*)NativeMemory.Alloc((nuint)size);
                    int n = readNative(rel, 0, (int)size, buf);
                    if (n < 0)
                    {
                        NativeMemory.Free(buf);
                        return null;
                    }

                    return new WebResourcePackStore.NativeBufferStream(buf, n);
                }

                return new OpfsPagedReadStream(rel, size);
            }

            // Write / ReadWrite: buffer and commit atomically on Dispose (for Create/Truncate/OpenOrCreate).
            if (mode == FileMode.Open && !index.ContainsKey(rel))
                throw new FileNotFoundException($"OPFS file not found: {rel}", rel);

            var ws = new OpfsWriteStream(this, rel);
            if ((mode == FileMode.Open || mode == FileMode.OpenOrCreate || mode == FileMode.Append) && index.TryGetValue(rel, out long existingSize) && existingSize > 0)
            {
                using var existing = GetStream(rel, FileAccess.Read, FileMode.Open);
                existing?.CopyTo(ws);
                if (mode != FileMode.Append)
                    ws.Position = 0;
            }

            return ws;
        }

        internal static int readNative(string rel, int offset, int length, byte* dst)
        {
            IntPtr p = Marshal.StringToCoTaskMemUTF8(rel);
            try { return xc_opfs_read(p, offset, length, dst); }
            finally { Marshal.FreeCoTaskMem(p); }
        }

        internal void commitWrite(string rel, byte* data, int length)
        {
            IntPtr p = Marshal.StringToCoTaskMemUTF8(rel);
            try
            {
                int rc = xc_opfs_write(p, data, length);
                if (rc != 0)
                    throw new IOException($"OPFS write failed ({rc}): {rel}");

                index[rel] = length;
            }
            finally
            {
                Marshal.FreeCoTaskMem(p);
            }
        }

        public override bool OpenFileExternally(string filename) => host?.OpenFileExternally(GetFullPath(filename)) == true;
        public override bool PresentFileExternally(string filename) => host?.PresentFileExternally(GetFullPath(filename)) == true;

        /// <summary>
        /// Native-memory backed write buffer that commits atomically into OPFS on Dispose (zero managed LOH churn on imports).
        /// </summary>
        private sealed class OpfsWriteStream : Stream
        {
            private readonly WebOpfsStorage owner;
            private readonly string rel;
            private IntPtr bufPtr;
            private long capacity;
            private long length;
            private long position;
            private int disposed;

            public OpfsWriteStream(WebOpfsStorage owner, string rel)
            {
                this.owner = owner;
                this.rel = rel;
            }

            public override bool CanRead => true;
            public override bool CanSeek => true;
            public override bool CanWrite => true;
            public override long Length => length;

            public override long Position
            {
                get => position;
                set => position = value >= 0 ? value : throw new ArgumentOutOfRangeException(nameof(value));
            }

            private void ensureCapacity(long needed)
            {
                if (needed <= capacity)
                    return;

                long next = Math.Max(4096, capacity);
                while (next < needed)
                    next = next < (1 << 24) ? next * 2 : next + (8 << 20);

                void* newPtr = bufPtr == IntPtr.Zero
                    ? NativeMemory.Alloc((nuint)next)
                    : NativeMemory.Realloc((void*)bufPtr, (nuint)next);

                bufPtr = (IntPtr)newPtr;
                capacity = next;
            }

            public override void Write(byte[] buffer, int offset, int count) => Write(buffer.AsSpan(offset, count));

            public override void Write(ReadOnlySpan<byte> buffer)
            {
                if (buffer.IsEmpty)
                    return;

                long end = position + buffer.Length;
                ensureCapacity(end);
                if (position > length)
                    NativeMemory.Clear((byte*)bufPtr + length, (nuint)(position - length));

                buffer.CopyTo(new Span<byte>((byte*)bufPtr + position, buffer.Length));
                position = end;
                if (end > length)
                    length = end;
            }

            public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

            public override int Read(Span<byte> buffer)
            {
                if (position >= length || buffer.IsEmpty)
                    return 0;

                int n = (int)Math.Min(buffer.Length, length - position);
                new ReadOnlySpan<byte>((byte*)bufPtr + position, n).CopyTo(buffer);
                position += n;
                return n;
            }

            public override long Seek(long offset, SeekOrigin origin)
            {
                long target = origin switch
                {
                    SeekOrigin.Begin => offset,
                    SeekOrigin.Current => position + offset,
                    SeekOrigin.End => length + offset,
                    _ => throw new ArgumentOutOfRangeException(nameof(origin)),
                };
                if (target < 0)
                    throw new IOException("Seek before beginning of stream");
                position = target;
                return position;
            }

            public override void SetLength(long value)
            {
                if (value < 0)
                    throw new ArgumentOutOfRangeException(nameof(value));
                if (value > capacity)
                    ensureCapacity(value);
                if (value > length)
                    NativeMemory.Clear((byte*)bufPtr + length, (nuint)(value - length));
                length = value;
                if (position > length)
                    position = length;
            }

            public override void Flush()
            {
            }

            protected override void Dispose(bool disposing)
            {
                if (Interlocked.Exchange(ref disposed, 1) != 0)
                    return;

                IntPtr p = Interlocked.Exchange(ref bufPtr, IntPtr.Zero);
                try
                {
                    if (disposing)
                        owner.commitWrite(rel, (byte*)p, checked((int)length));
                }
                finally
                {
                    if (p != IntPtr.Zero)
                        NativeMemory.Free((void*)p);
                }

                base.Dispose(disposing);
            }

            ~OpfsWriteStream()
            {
                Dispose(false);
            }
        }

        /// <summary>
        /// Paged read-only stream for large (>16 MB) OPFS files such as beatmap videos so they never allocate huge WASM buffers.
        /// </summary>
        private sealed class OpfsPagedReadStream : Stream
        {
            private readonly string rel;
            private readonly long length;
            private IntPtr pagePtr;
            private long pageOffset = -1;
            private int pageCount;
            private long position;
            private int disposed;

            public OpfsPagedReadStream(string rel, long length)
            {
                this.rel = rel;
                this.length = length;
                pagePtr = (IntPtr)NativeMemory.Alloc((nuint)page_size);
            }

            public override bool CanRead => true;
            public override bool CanSeek => true;
            public override bool CanWrite => false;
            public override long Length => length;

            public override long Position
            {
                get => position;
                set => position = value >= 0 ? value : throw new ArgumentOutOfRangeException(nameof(value));
            }

            public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

            public override int Read(Span<byte> buffer)
            {
                if (position >= length || buffer.IsEmpty)
                    return 0;

                int total = 0;
                while (total < buffer.Length && position < length)
                {
                    if (pageOffset < 0 || position < pageOffset || position >= pageOffset + pageCount)
                    {
                        long start = (position / page_size) * page_size;
                        int want = (int)Math.Min(page_size, length - start);
                        int got = readNative(rel, checked((int)start), want, (byte*)pagePtr);
                        if (got <= 0)
                            break;
                        pageOffset = start;
                        pageCount = got;
                    }

                    int offInPage = (int)(position - pageOffset);
                    int take = Math.Min(buffer.Length - total, pageCount - offInPage);
                    new ReadOnlySpan<byte>((byte*)pagePtr + offInPage, take).CopyTo(buffer.Slice(total, take));
                    position += take;
                    total += take;
                }

                return total;
            }

            public override long Seek(long offset, SeekOrigin origin)
            {
                long target = origin switch
                {
                    SeekOrigin.Begin => offset,
                    SeekOrigin.Current => position + offset,
                    SeekOrigin.End => length + offset,
                    _ => throw new ArgumentOutOfRangeException(nameof(origin)),
                };
                if (target < 0)
                    throw new IOException("Seek before beginning of stream");
                position = target;
                return position;
            }

            public override void Flush() { }
            public override void SetLength(long value) => throw new NotSupportedException();
            public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

            protected override void Dispose(bool disposing)
            {
                if (Interlocked.Exchange(ref disposed, 1) != 0)
                    return;

                IntPtr p = Interlocked.Exchange(ref pagePtr, IntPtr.Zero);
                if (p != IntPtr.Zero)
                    NativeMemory.Free((void*)p);

                base.Dispose(disposing);
            }

            ~OpfsPagedReadStream()
            {
                Dispose(false);
            }
        }
    }
}
