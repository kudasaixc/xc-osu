// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

#nullable disable

using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using JetBrains.Annotations;
using osu.Framework.Extensions.ImageExtensions;
using osu.Framework.Graphics.Primitives;
using osu.Framework.Graphics.Rendering;
using osu.Framework.Logging;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.Formats;
using SixLabors.ImageSharp.Formats.Bmp;
using SixLabors.ImageSharp.Formats.Gif;
using SixLabors.ImageSharp.Formats.Jpeg;
using SixLabors.ImageSharp.Formats.Png;
using SixLabors.ImageSharp.Formats.Webp;
using SixLabors.ImageSharp.PixelFormats;
using StbiSharp;

namespace osu.Framework.Graphics.Textures
{
    /// <summary>
    /// Low level class for queueing texture uploads to the GPU.
    /// Should be manually disposed if not queued for upload via <see cref="Texture.SetData(ITextureUpload)"/>.
    /// </summary>
    public class TextureUpload : ITextureUpload
    {
        /// <summary>
        /// The target mipmap level to upload into.
        /// </summary>
        public int Level { get; set; }

        /// <summary>
        /// The target bounds for this upload. If not specified, will assume to be (0, 0, width, height).
        /// </summary>
        public RectangleI Bounds { get; set; }

        public ReadOnlySpan<Rgba32> Data => stbiImage != null ? MemoryMarshal.Cast<byte, Rgba32>(stbiImage.Data) : pixelMemory.Span;

        public int Width => stbiImage?.Width ?? image?.Width ?? 0;

        public int Height => stbiImage?.Height ?? image?.Height ?? 0;

        /// <summary>
        /// The backing texture. A handle is kept to avoid early GC.
        /// </summary>
        private readonly Image<Rgba32> image;

        private StbiImage stbiImage;

        private ReadOnlyPixelMemory<Rgba32> pixelMemory;

        /// <summary>
        /// Create an upload from a <see cref="TextureUpload"/>. This is the preferred method.
        /// </summary>
        /// <param name="image">The texture to upload.</param>
        public TextureUpload(Image<Rgba32> image)
        {
            this.image = image;
            pixelMemory = image.CreateReadOnlyPixelMemory();
        }

        /// <summary>
        /// Create an upload from an arbitrary image stream.
        /// Note that this bypasses per-platform image loading optimisations.
        /// Use <see cref="TextureLoaderStore"/> as provided from GameHost where possible.
        /// </summary>
        /// <param name="stream">The image content.</param>
        public TextureUpload(Stream stream)
        {
            if (OperatingSystem.IsBrowser() && tryLoadStbiImage(stream, out var decoded))
            {
                stbiImage = decoded;
                return;
            }

            image = OperatingSystem.IsBrowser() ? Image.Load<Rgba32>(DECODER_OPTIONS, stream) : LoadFromStream<Rgba32>(stream);
            pixelMemory = image.CreateReadOnlyPixelMemory();
        }

        private static bool stbiNotFound;

        internal static readonly DecoderOptions DECODER_OPTIONS = new DecoderOptions
        {
            Configuration = new SixLabors.ImageSharp.Configuration(
                new PngConfigurationModule(),
                new JpegConfigurationModule(),
                new GifConfigurationModule(),
                new BmpConfigurationModule(),
                new WebpConfigurationModule()
            )
        };

        internal static Image<TPixel> LoadFromStream<TPixel>(Stream stream) where TPixel : unmanaged, IPixel<TPixel>
        {
            if (loadUsingStbi(stream, out Image<TPixel> loadPixelData))
                return loadPixelData;

            return Image.Load<TPixel>(DECODER_OPTIONS, stream);
        }

        private static unsafe bool tryLoadStbiImage(Stream stream, [CanBeNull] out StbiImage decoded)
        {
            decoded = null;
            if (stbiNotFound || stream == null)
                return false;

            long initialPos = stream.CanSeek ? stream.Position : 0;

            try
            {
                // Zero-copy fast path for native streams (WebResourcePackStore / WebOpfsStorage NativeBufferStream).
                if (stream is UnmanagedMemoryStream ums)
                {
                    int remaining = checked((int)(ums.Length - ums.Position));
                    if (remaining <= 0)
                        return false;

                    decoded = Stbi.LoadFromMemory(new ReadOnlySpan<byte>(ums.PositionPointer, remaining), 4);
                    ums.Position = ums.Length;
                    return true;
                }

                // Zero-copy fast path for MemoryStream backed by an exposed array.
                if (stream is MemoryStream ms && ms.TryGetBuffer(out ArraySegment<byte> seg))
                {
                    int pos = checked((int)ms.Position);
                    int remaining = checked((int)(ms.Length - ms.Position));
                    if (remaining <= 0)
                        return false;

                    decoded = Stbi.LoadFromMemory(seg.AsSpan(pos, remaining), 4);
                    ms.Position = ms.Length;
                    return true;
                }

                int len = checked((int)(stream.Length - initialPos));
                if (len <= 0)
                    return false;

                if (OperatingSystem.IsBrowser())
                {
                    byte* tmp = (byte*)NativeMemory.Alloc((nuint)len);
                    try
                    {
                        stream.ReadExactly(new Span<byte>(tmp, len));
                        decoded = Stbi.LoadFromMemory(new ReadOnlySpan<byte>(tmp, len), 4);
                        return true;
                    }
                    finally
                    {
                        NativeMemory.Free(tmp);
                    }
                }

                using (var buffer = SixLabors.ImageSharp.Configuration.Default.MemoryAllocator.Allocate<byte>(len))
                {
                    stream.ReadExactly(buffer.Memory.Span);
                    decoded = Stbi.LoadFromMemory(buffer.Memory.Span, 4);
                    return true;
                }
            }
            catch (Exception e)
            {
                if (e is DllNotFoundException)
                    stbiNotFound = true;

                Logger.Log($"Texture could not be loaded via STB; falling back to ImageSharp: {e.Message}");
                if (stream.CanSeek)
                    stream.Position = initialPos;
            }

            return false;
        }

        private static bool loadUsingStbi<TPixel>(Stream stream, [CanBeNull] out Image<TPixel> image) where TPixel : unmanaged, IPixel<TPixel>
        {
            image = null;
            if (!tryLoadStbiImage(stream, out var decoded))
                return false;

            using (decoded)
            {
                image = Image.LoadPixelData(MemoryMarshal.Cast<byte, TPixel>(decoded.Data), decoded.Width, decoded.Height);
                return true;
            }
        }

        /// <summary>
        /// Create an empty upload. Used by <see cref="IFrameBuffer"/> for initialisation.
        /// </summary>
        internal TextureUpload()
        {
        }

        #region IDisposable Support

        private int disposed;

        ~TextureUpload()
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

            var stbi = Interlocked.Exchange(ref stbiImage, null);
            stbi?.Dispose();

            if (isDisposing)
            {
                image?.Dispose();
                pixelMemory.Dispose();
            }
        }

        #endregion
    }
}
