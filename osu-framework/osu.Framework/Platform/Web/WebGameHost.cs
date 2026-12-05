// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.
// xc-osu! web port (xc softworks)

using System;
using System.Collections.Generic;
using osu.Framework.Configuration;
using osu.Framework.Development;
using osu.Framework.Input.Handlers;
using osu.Framework.Input.Handlers.Keyboard;
using osu.Framework.Input.Handlers.Mouse;
using osu.Framework.Input.Handlers.Touch;
using osu.Framework.Logging;
using osu.Framework.Threading;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;

namespace osu.Framework.Platform.Web
{
    /// <summary>
    /// Game host running inside a browser (WebAssembly, multithreaded runtime).
    /// <list type="bullet">
    /// <item>Draw thread: dedicated web worker owning an OffscreenCanvas + WebGL2 context, paced by requestAnimationFrame.</item>
    /// <item>Update / audio / input threads: regular .NET threads (web workers backed by SharedArrayBuffer).</item>
    /// </list>
    /// </summary>
    public class WebGameHost : SDLGameHost
    {
        public const string STORAGE_ROOT = "/xc";

        public WebGameHost(string gameName, HostOptions? options = null)
            : base(gameName, options)
        {
            WebDrawWorker.Start();
        }

        public override bool CanExit => false;

        public override IEnumerable<string> UserStoragePaths => new[] { STORAGE_ROOT };

        public override Storage GetStorage(string path) => new WebNativeStorage(path, this);

        protected override Storage GetDefaultGameStorage() => GetStorage(STORAGE_ROOT).GetStorageForDirectory(Name);

        public override bool OpenFileExternally(string filename)
        {
            WebNative.UiCall(UiOp.PresentFile, s: filename);
            return true;
        }

        public override bool PresentFileExternally(string filename) => OpenFileExternally(filename);

        public override void OpenUrlExternally(string url) => WebNative.UiCall(UiOp.OpenUrl, s: url);

        protected override IWindow CreateWindow(GraphicsSurfaceType preferredSurface) => new WebWindow
        {
            ScheduleToUpdate = action =>
            {
                var scheduler = UpdateThread?.Scheduler;
                if (scheduler != null) scheduler.Add(action);
                else action();
            },
        };

        protected override Clipboard CreateClipboard() => new WebClipboard();

        protected override void ChooseAndSetupRenderer() => SetupRendererAndWindow(new WebGLRenderer(), GraphicsSurfaceType.OpenGL);

        protected override DrawThread CreateDrawThread(Action onNewFrame) => new WebDrawThread(onNewFrame, this);

        // The draw worker runs once per requestAnimationFrame. Spinning there for a new update frame (stock behaviour, up to
        // 100 ms) makes it miss display refreshes whenever the update thread hitches; without a new frame it simply keeps the
        // previous one on screen. XC_DRAW_WAIT=1 restores the stock wait for A/B comparisons.
        private static readonly bool draw_wait = Environment.GetEnvironmentVariable("XC_DRAW_WAIT") == "1";

        protected override int DrawReadTimeout => draw_wait ? base.DrawReadTimeout : 0;

        protected override void DrawFrame()
        {
            base.DrawFrame();
            WebDrawWorker.NoteFrame(DidRenderFrame);
        }

        protected override void SetupConfig(IDictionary<FrameworkSetting, object> defaultOverrides)
        {
            defaultOverrides[FrameworkSetting.ExecutionMode] = ExecutionMode.MultiThreaded;
            base.SetupConfig(defaultOverrides);

            // the draw thread is bound to the canvas worker, so single-threaded execution is impossible on the web.
            var executionMode = Config.GetBindable<ExecutionMode>(FrameworkSetting.ExecutionMode);
            executionMode.Value = ExecutionMode.MultiThreaded;
            executionMode.Disabled = true;

            // xc-osu! launcher overrides (only present when chosen on the launch screen)
            if (Enum.TryParse(Environment.GetEnvironmentVariable("XC_FRAMESYNC"), true, out FrameSync frameSync))
            {
                Config.SetValue(FrameworkSetting.FrameSync, frameSync);
                Logger.Log($"launcher: frame limiter forced to {frameSync}");
            }

            if (launchHz("XC_INACTIVE_HZ") is double inactive)
            {
                MaximumInactiveHz = inactive;
                Logger.Log($"launcher: inactive rate capped at {inactive} Hz");
            }
        }

        private static double? launchHz(string name)
            => double.TryParse(Environment.GetEnvironmentVariable(name), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out double hz) && hz > 0 ? hz : null;

        private readonly double? maxDrawHz = launchHz("XC_MAX_DRAW_HZ");
        private readonly double? maxUpdateHz = launchHz("XC_MAX_UPDATE_HZ");
        private readonly double? forcedAudioHz = launchHz("XC_AUDIO_HZ");
        private static readonly bool menu_update_cap = Environment.GetEnvironmentVariable("XC_MENU_UPDATE_CAP") != "0";
        private static readonly bool draw_node_pacing = Environment.GetEnvironmentVariable("XC_DRAWNODE_PACING") != "0";

        private volatile bool isPlaying;

        /// <summary>
        /// Notifies the web host whether active gameplay is running. Outside gameplay, update rate is matched closer
        /// to display refresh to free CPU/TDP headroom for the draw worker and integrated GPUs; during gameplay, audio
        /// thread polling is raised to 1000 Hz to minimise hitsound scheduling latency.
        /// </summary>
        public void SetPlaying(bool playing)
        {
            if (isPlaying == playing)
                return;

            isPlaying = playing;
            WebNative.UiCall(UiOp.SetPlaying, playing ? 1 : 0);

            if (forcedAudioHz == null && AudioThread != null)
                AudioThread.ActiveHz = playing ? 1000 : 500;

            RefreshFrameSyncMode();
        }

        protected override bool ShouldGenerateDrawNodes(bool hasUnreadFrame)
        {
            if (!draw_node_pacing || !hasUnreadFrame)
                return true;

            long lastRaf = WebDrawWorker.LastRafTimestamp;
            if (lastRaf == 0)
                return true;

            double elapsed = System.Diagnostics.Stopwatch.GetElapsedTime(lastRaf).TotalMilliseconds;
            double period = WebDrawWorker.EstimatedRafPeriodMs;
            // On high-refresh displays (>~200 Hz) period * 0.85 drops below 5 ms; Math.Clamp throws when min > max.
            double maxLead = period * 0.85;
            double lead = Math.Clamp(LastUpdateDrawNodesMs * 2.0 + 3.0, Math.Min(5.0, maxLead), maxLead);
            return elapsed >= period - lead;
        }

        protected override void AdjustFrameLimits(ref double drawHz, ref double updateHz)
        {
            if (maxDrawHz is double d) drawHz = Math.Min(drawHz, d);

            // An explicit launcher ceiling remains authoritative (including values above 240).
            if (maxUpdateHz is double u)
            {
                updateHz = Math.Min(updateHz, u);
                return;
            }

            double measuredRefresh = 0;
            double rafPeriod = WebDrawWorker.EstimatedRafPeriodMs;
            if (rafPeriod >= 1.0 && rafPeriod <= 100.0)
                measuredRefresh = 1000.0 / rafPeriod;

            double refresh = Math.Max(Window?.CurrentDisplayMode.Value.RefreshRate ?? 60, measuredRefresh);
            if (refresh <= 0) refresh = 60;

            if (!isPlaying && menu_update_cap)
            {
                // Always keep update at least 2x display refresh (min 120 Hz): matching 1x refresh (60 Hz)
                // beats against async rAF (DrawReadTimeout=0) and drops ~15-20% of frames as empty repeats.
                updateHz = Math.Min(updateHz, Math.Clamp(refresh * 2, 120, 180));
            }
            else
            {
                // Match high-refresh displays up to 360 Hz during gameplay so 360 Hz monitors don't beat against
                // a 240 Hz update cap (~35% empty repeated frames), while keeping a floor of 240 Hz on 60-240 Hz panels.
                double playCap = Math.Clamp(Math.Ceiling(refresh), 240, 360);
                updateHz = Math.Min(updateHz, playCap);
            }
        }

        protected override void SetupForRun()
        {
            base.SetupForRun();

            // XC_AUDIO_HZ: the audio thread polls every track / sample / mixer each frame (1000 Hz by default, ~20 % of a core
            // on a laptop). Mixing itself runs in xcbass and the AudioWorklet; defaulting to 500 Hz in menus (and 1000 Hz
            // during gameplay via SetPlaying) frees CPU in menus without adding hitsound scheduling latency in play.
            double audioHz = forcedAudioHz ?? (isPlaying ? 1000 : 500);
            AudioThread.ActiveHz = Math.Clamp(audioHz, 250, 1000);

            // XC_LOG: "verbose" = everything for the whole session, "boot" = everything until the menu shows up (the launch
            // screen renders those lines), anything else = Important and above. XC_VERBOSE_LOG=1 (?log) is the legacy switch.
            string logMode = Environment.GetEnvironmentVariable("XC_LOG") ?? string.Empty;
            bool verboseLog = DebugUtils.IsDebugBuild || Environment.GetEnvironmentVariable("XC_VERBOSE_LOG") == "1" || logMode == "verbose" || logMode == "boot";
            bool bootSignalled = false;
            bool bootOnly = logMode == "boot" && !DebugUtils.IsDebugBuild && Environment.GetEnvironmentVariable("XC_VERBOSE_LOG") != "1";

            // Mirror the framework log to the browser devtools console (files in the virtual FS are invisible otherwise).
            Logger.NewEntry += entry =>
            {
                if (entry.Target == LoggingTarget.Performance)
                    return;

                // the intro (or the main menu when the intro is skipped) means the boot is over; the launch screen waits for
                // this line, so it is printed whatever the log level
                if (!bootSignalled && entry.Message.Contains(" entered ", StringComparison.Ordinal)
                                   && (entry.Message.Contains(" entered Intro", StringComparison.Ordinal) || entry.Message.Contains(" entered MainMenu", StringComparison.Ordinal)))
                {
                    bootSignalled = true;
                    if (bootOnly) verboseLog = false;
                    Console.WriteLine($"[{entry.LoggerName ?? entry.Target?.ToString()}] {entry.Message}");
                    Console.WriteLine("[launch] boot complete" + (bootOnly ? ", console back to important messages only" : string.Empty));
                    return;
                }

                if (entry.Level < LogLevel.Important && !verboseLog && entry.Exception == null)
                    return;

                string line = $"[{entry.LoggerName ?? entry.Target?.ToString()}] {entry.Message}";
                if (entry.Exception != null) line += "\n" + entry.Exception;

                if (entry.Level == LogLevel.Error) Console.Error.WriteLine(line);
                else Console.WriteLine(line);
            };

            Logger.Log($"xc-osu! web host starting ({Environment.ProcessorCount} logical cores, {Environment.Version})", level: LogLevel.Important);
            Logger.Log($"launcher: audio thread at {AudioThread.ActiveHz} Hz" + (forcedAudioHz == null ? " (1000 Hz in gameplay)" : string.Empty), level: LogLevel.Important);
        }

        protected override IEnumerable<InputHandler> CreateAvailableInputHandlers()
        {
            yield return new KeyboardHandler();
            yield return new WebTabletHandler();
            yield return new WebPenHandler();
            yield return new MouseHandler();
            yield return new TouchHandler();
        }
    }

    internal sealed class WebNativeStorage : NativeStorage
    {
        private readonly GameHost? host;

        public WebNativeStorage(string path, GameHost? host = null)
            : base(path, host)
        {
            this.host = host;
        }

        public override Storage GetStorageForDirectory(string path)
        {
            ArgumentNullException.ThrowIfNull(path);

            string trimmed = path.Trim('/', '\\');
            if (string.Equals(trimmed, "files", StringComparison.Ordinal) && WebOpfsStorage.IsAvailable)
            {
                string fullPath = GetFullPath(path, createIfNotExisting: false);
                return WebOpfsStorage.GetOrCreate(fullPath, host);
            }

            return base.GetStorageForDirectory(path);
        }
    }

    internal class WebClipboard : Clipboard
    {
        public override string? GetText()
        {
            var shared = WebShared.Instance;
            int len = shared.Read(WebShared.CLIPBOARD_SEQ + 2);
            return len <= 0 ? null : shared.ReadText(shared.Read(WebShared.CLIPBOARD_SEQ + 1), len);
        }

        public override void SetText(string text) => WebNative.UiCall(UiOp.SetClipboardText, s: text);

        public override Image<TPixel>? GetImage<TPixel>() => null;

        public override bool SetImage(Image image) => false;
    }
}
