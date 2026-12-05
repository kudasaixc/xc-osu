// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

#nullable disable

using System;
using System.Buffers;
using System.Runtime.InteropServices;
using System.Threading;
using osu.Framework.Graphics.Primitives;
using SixLabors.ImageSharp.Memory;
using SixLabors.ImageSharp.PixelFormats;

namespace osu.Framework.Graphics.Textures
{
    public unsafe class MemoryAllocatorTextureUpload : ITextureUpload
    {
        public Span<Rgba32> RawData => nativePtr != IntPtr.Zero
            ? new Span<Rgba32>((Rgba32*)nativePtr, pixelCount)
            : memoryOwner.Memory.Span;

        public ReadOnlySpan<Rgba32> Data => RawData;

        private readonly IMemoryOwner<Rgba32> memoryOwner;
        private IntPtr nativePtr;
        private readonly int pixelCount;

        public int Level { get; set; }

        public RectangleI Bounds { get; set; }

        /// <summary>
        /// Create an empty raw texture with an efficient shared memory backing.
        /// </summary>
        /// <param name="width">The width of the texture.</param>
        /// <param name="height">The height of the texture.</param>
        /// <param name="memoryAllocator">The source to retrieve memory from. Shared default is used if null.</param>
        public MemoryAllocatorTextureUpload(int width, int height, MemoryAllocator memoryAllocator = null)
        {
            pixelCount = width * height;

            if (OperatingSystem.IsBrowser() && memoryAllocator == null)
            {
                // xc-osu!: allocate atlas padding / raw uploads natively on browser (zero managed GC pressure).
                nativePtr = (IntPtr)NativeMemory.AllocZeroed((nuint)Math.Max(1, pixelCount), (nuint)sizeof(Rgba32));
            }
            else
            {
                memoryOwner = (memoryAllocator ?? SixLabors.ImageSharp.Configuration.Default.MemoryAllocator).Allocate<Rgba32>(pixelCount);
            }
        }

        #region IDisposable Support

        private int disposed;

        ~MemoryAllocatorTextureUpload()
        {
            Dispose(false);
        }

        public void Dispose()
        {
            Dispose(true);
            GC.SuppressFinalize(this);
        }

        protected virtual void Dispose(bool isDisposing)
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0)
                return;

            IntPtr ptr = Interlocked.Exchange(ref nativePtr, IntPtr.Zero);
            if (ptr != IntPtr.Zero)
                NativeMemory.Free((void*)ptr);

            if (isDisposing)
                memoryOwner?.Dispose();
        }

        #endregion
    }
}
