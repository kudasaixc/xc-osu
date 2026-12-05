// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Buffers;
using System.Runtime.InteropServices;
using System.Threading;
using osuTK.Graphics.ES30;
using GL = osu.Framework.Platform.Web.WebGL;
using osu.Framework.Statistics;
using osu.Framework.Development;
using osu.Framework.Graphics.Rendering;
using osu.Framework.Graphics.Rendering.Vertices;
using SixLabors.ImageSharp.Memory;

namespace osu.Framework.Graphics.OpenGL.Buffers
{
    internal abstract unsafe class GLVertexBuffer<T> : IVertexBuffer, IDisposable
        where T : unmanaged, IEquatable<T>, IVertex
    {
        protected static readonly int STRIDE = GLVertexUtils<T>.STRIDE;

        protected readonly GLRenderer Renderer;
        private readonly BufferUsageHint usage;

        private Memory<T> vertexMemory;
        private IMemoryOwner<T>? memoryOwner;
        private IntPtr nativeMemoryPtr;

        private bool isInitialised;
        private bool pooledDirty;
        private int vaoId;
        private int vboId;

        protected GLVertexBuffer(GLRenderer renderer, int amountVertices, BufferUsageHint usage)
        {
            Renderer = renderer;
            this.usage = usage;

            Size = amountVertices;
        }

        /// <summary>
        /// Sets the vertex at a specific index of this <see cref="GLVertexBuffer{T}"/>.
        /// </summary>
        /// <param name="vertexIndex">The index of the vertex.</param>
        /// <param name="vertex">The vertex.</param>
        /// <returns>Whether the vertex changed.</returns>
        public bool SetVertex(int vertexIndex, T vertex)
        {
            ref var currentVertex = ref getSpan()[vertexIndex];
            bool isNewVertex = !currentVertex.Equals(vertex);

            currentVertex = vertex;

            return isNewVertex;
        }

        /// <summary>
        /// Gets the number of vertices in this <see cref="GLVertexBuffer{T}"/>.
        /// </summary>
        public int Size { get; }

        /// <summary>
        /// Initialises this <see cref="GLVertexBuffer{T}"/>. Guaranteed to be run on the draw thread.
        /// </summary>
        protected virtual void Initialise()
        {
            ThreadSafety.EnsureDrawThread();

            int size = Size * STRIDE;

            vboId = GL.GenBuffer();
            Renderer.BindArrayBuffer(vboId);
            GL.BufferData(BufferTarget.ArrayBuffer, (IntPtr)size, ref getSpan()[0], usage);

            GLVertexUtils<T>.SetAttributes();
        }

        ~GLVertexBuffer()
        {
            Renderer.ScheduleDisposal(static v => v.Dispose(false), this);
        }

        public void Dispose()
        {
            Dispose(true);
            GC.SuppressFinalize(this);
        }

        protected bool IsDisposed { get; private set; }

        protected virtual void Dispose(bool disposing)
        {
            if (IsDisposed)
                return;

            ((IVertexBuffer)this).Free();

            IsDisposed = true;
        }

        public void Bind(bool forRendering)
        {
            ObjectDisposedException.ThrowIf(IsDisposed, this);

            if (!isInitialised)
            {
                if (Renderer.TryTakePooledVertexArray(GetType(), Size * STRIDE, out vaoId, out vboId))
                {
                    // xc-osu!: a recycled pair keeps its attribute setup and index buffer binding; only the contents are stale.
                    // Avoid uploading the entire Size * STRIDE buffer here — UpdateRange / Draw uploads only the drawn vertices.
                    Renderer.BindVertexArray(vaoId);
                    pooledDirty = true;
                }
                else
                {
                    Renderer.BindVertexArray(vaoId = GL.GenVertexArray());
                    Initialise();
                }

                isInitialised = true;
            }
            else
                Renderer.BindVertexArray(vaoId);
        }

        public virtual void Unbind()
        {
        }

        protected virtual int ToElements(int vertices) => vertices;

        protected virtual int ToElementIndex(int vertexIndex) => vertexIndex;

        protected abstract PrimitiveTopology Topology { get; }

        public void Draw()
        {
            DrawRange(0, Size);
        }

        public void DrawRange(int startIndex, int endIndex)
        {
            Bind(true);
            if (pooledDirty)
                UpdateRange(0, endIndex);
            Renderer.DrawVertices(Topology, ToElementIndex(startIndex), ToElements(endIndex - startIndex));
        }

        public void Update()
        {
            UpdateRange(0, Size);
        }

        internal bool ConsumePooledDirty()
        {
            if (!pooledDirty)
                return false;

            pooledDirty = false;
            return true;
        }

        public void UpdateRange(int startIndex, int endIndex)
        {
            Bind(false);

            if (pooledDirty)
            {
                startIndex = 0;
                pooledDirty = false;
            }

            int countVertices = endIndex - startIndex;

            Renderer.BindArrayBuffer(vboId);
            GL.BufferSubData(BufferTarget.ArrayBuffer, startIndex * STRIDE, (IntPtr)(countVertices * STRIDE), ref getSpan()[startIndex]);

            FrameStatistics.Add(StatisticsCounterType.VerticesUpl, countVertices);
        }

        private Span<T> getSpan()
        {
            ThreadSafety.EnsureDrawThread();

            if (!InUse)
            {
                if (RuntimeInfo.IsBrowser)
                {
                    // xc-osu!: allocate CPU vertex staging memory natively so VBOs never churn Mono's managed heap / LOS
                    // or compete with the ImageSharp managed pool (eliminates 1-19 MB/frame draw allocations and major GC freezes).
                    nativeMemoryPtr = (IntPtr)NativeMemory.AllocZeroed((nuint)Math.Max(1, Size), (nuint)sizeof(T));
                }
                else
                {
                    memoryOwner = SixLabors.ImageSharp.Configuration.Default.MemoryAllocator.Allocate<T>(Size, AllocationOptions.Clean);
                    vertexMemory = memoryOwner.Memory;
                }

                Renderer.RegisterVertexBufferUse(this);
            }

            LastUseFrameIndex = Renderer.FrameIndex;

            return RuntimeInfo.IsBrowser
                ? new Span<T>((T*)nativeMemoryPtr, Size)
                : vertexMemory.Span;
        }

        public ulong LastUseFrameIndex { get; private set; }

        public bool InUse => LastUseFrameIndex > 0;

        void IVertexBuffer.Free()
        {
            if (isInitialised && !Renderer.TryPoolVertexArray(GetType(), Size * STRIDE, vaoId, vboId))
            {
                GL.DeleteBuffer(vboId);
                Renderer.NotifyBufferDeleted(vboId);
                GL.DeleteVertexArray(vaoId);
                Renderer.NotifyVertexArrayDeleted(vaoId);
            }

            IntPtr nativePtr = Interlocked.Exchange(ref nativeMemoryPtr, IntPtr.Zero);
            if (nativePtr != IntPtr.Zero)
                NativeMemory.Free((void*)nativePtr);

            memoryOwner?.Dispose();
            memoryOwner = null;
            vertexMemory = Memory<T>.Empty;

            LastUseFrameIndex = 0;

            isInitialised = false;
            pooledDirty = false;
        }
    }
}
