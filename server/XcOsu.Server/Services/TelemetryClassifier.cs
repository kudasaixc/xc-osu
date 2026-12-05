// xc-osu! server: shared hardware/display/browser classification, histogram math and measurement validation. xc softworks (kudasaixc)

using System.Globalization;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;

namespace XcOsu.Server.Services;

public static class TelemetryClassifier
{
    public static readonly double[] Edges =
    {
        0.25, 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 17, 20, 25, 33, 50, 75, 100, 150, 250, 500, 1000
    };

    public const int BUCKET_COUNT = 26;

    private static readonly Regex softwareRx = new(
        @"Basic Render Driver|SwiftShader|llvmpipe|softpipe|Software Rasterizer|\bWARP\b",
        RegexOptions.IgnoreCase | RegexOptions.Compiled, TimeSpan.FromMilliseconds(100));

    private static readonly Regex appleRx = new(
        @"Apple\s*(GPU|M\d|A\d)|ANGLE\s*\(Apple",
        RegexOptions.IgnoreCase | RegexOptions.Compiled, TimeSpan.FromMilliseconds(100));

    private static readonly Regex nvidiaDiscreteRx = new(
        @"NVIDIA|GeForce|Quadro|Tesla|TITAN|\bRTX\b|\bGTX\b",
        RegexOptions.IgnoreCase | RegexOptions.Compiled, TimeSpan.FromMilliseconds(100));

    private static readonly Regex amdIntegratedRx = new(
        @"Radeon\s*\(TM\)\s*Graphics|Radeon\s+Vega\s*\d*\s*Graphics|AMD\s+Radeon\s+Graphics\b|AMD\s+Radeon\s+7\d0M|AMD\s+Radeon\s+6\d0M|AMD\s+Radeon\s+8\d0M|Vega\s*\d+\s*Graphics",
        RegexOptions.IgnoreCase | RegexOptions.Compiled, TimeSpan.FromMilliseconds(100));

    private static readonly Regex amdDiscreteRx = new(
        @"Radeon\s+(RX|Pro|R9|R7|R5|HD|VII|Instinct|W\d)|AMD.*Navi|AMD.*RDNA",
        RegexOptions.IgnoreCase | RegexOptions.Compiled, TimeSpan.FromMilliseconds(100));

    private static readonly Regex intelIntegratedRx = new(
        @"Intel.*(UHD|HD\s+Graphics|Iris|Graphics\s*\(|Graphics$|\bXe\b|Mesa\s+Intel)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled, TimeSpan.FromMilliseconds(100));

    private static readonly HashSet<string> startupScreens = new(StringComparer.OrdinalIgnoreCase)
    {
        "boot", "Intro", "IntroTriangles", "IntroCircles", "IntroWelcome", "Loader", "Boot", "Disclaimer", "Startup"
    };

    public static bool IsSoftwareRenderer(string? gpu) =>
        !string.IsNullOrWhiteSpace(gpu) && softwareRx.IsMatch(gpu);

    /// <summary>Broad public hardware category (never exposes exact GPU model or PCI ID).</summary>
    public static string ClassifyGpuCategory(string? gpu)
    {
        if (string.IsNullOrWhiteSpace(gpu)) return "other_supported";
        if (softwareRx.IsMatch(gpu)) return "software_rendering";
        if (appleRx.IsMatch(gpu)) return "apple_silicon";
        if (nvidiaDiscreteRx.IsMatch(gpu)) return "nvidia_dedicated";
        if (amdIntegratedRx.IsMatch(gpu)) return "amd_integrated";
        if (amdDiscreteRx.IsMatch(gpu)) return "amd_dedicated";
        if (intelIntegratedRx.IsMatch(gpu)) return "intel_integrated";
        if (gpu.Contains("AMD", StringComparison.OrdinalIgnoreCase) || gpu.Contains("Radeon", StringComparison.OrdinalIgnoreCase))
            return "amd_dedicated";
        return "other_supported";
    }

    public static string ClassifyRendererBackend(string? gpu)
    {
        if (string.IsNullOrWhiteSpace(gpu)) return "unknown";
        if (gpu.Contains("D3D11", StringComparison.OrdinalIgnoreCase) || gpu.Contains("Direct3D11", StringComparison.OrdinalIgnoreCase)) return "ANGLE D3D11";
        if (gpu.Contains("D3D9", StringComparison.OrdinalIgnoreCase) || gpu.Contains("Direct3D9", StringComparison.OrdinalIgnoreCase)) return "ANGLE D3D9";
        if (gpu.Contains("Metal", StringComparison.OrdinalIgnoreCase) || appleRx.IsMatch(gpu)) return "Metal / WebGL2";
        if (gpu.Contains("Vulkan", StringComparison.OrdinalIgnoreCase)) return "Vulkan / ANGLE";
        if (gpu.Contains("OpenGL ES", StringComparison.OrdinalIgnoreCase)) return "OpenGL ES";
        if (gpu.Contains("OpenGL", StringComparison.OrdinalIgnoreCase)) return "OpenGL";
        if (softwareRx.IsMatch(gpu)) return "Software Rasterizer";
        return "WebGL2";
    }

    /// <summary>Broad resolution tier computed from physical pixel area.</summary>
    public static string ClassifyResolutionBucket(double? cssWidth, double? cssHeight, double? dpr)
    {
        if (cssWidth is not > 0 || cssHeight is not > 0) return "unknown";
        double scale = dpr is > 0.25 and <= 6 ? dpr.Value : 1.0;
        double area = cssWidth.Value * scale * cssHeight.Value * scale;
        if (!double.IsFinite(area) || area <= 0) return "unknown";
        if (area <= 1920.0 * 1080.0 * 1.05) return "up_to_1080p";
        if (area <= 2560.0 * 1440.0 * 1.05) return "1080p_to_1440p";
        return "above_1440p";
    }

    /// <summary>Broad refresh-rate tier from estimated display refresh Hz.</summary>
    public static string ClassifyRefreshBucket(double? refreshHz)
    {
        if (refreshHz is not > 10 or > 1000) return "unknown";
        double hz = refreshHz.Value;
        if (hz <= 65) return "up_to_60hz";
        if (hz <= 125) return "61_to_120hz";
        if (hz <= 170) return "121_to_165hz";
        return "above_165hz";
    }

    /// <summary>Normalized browser name + major version (strips full raw UA string for data minimization).</summary>
    public static (string family, string normalized) NormalizeBrowser(string? rawUa)
    {
        if (string.IsNullOrWhiteSpace(rawUa)) return ("Other", "Other");
        var m = Regex.Match(rawUa, @"\bEdg(?:A|iOS)?/(\d+)", RegexOptions.None, TimeSpan.FromMilliseconds(50));
        if (m.Success) return ("Chromium", "Edge " + m.Groups[1].Value);
        m = Regex.Match(rawUa, @"\bOPR/(\d+)", RegexOptions.None, TimeSpan.FromMilliseconds(50));
        if (m.Success) return ("Chromium", "Opera " + m.Groups[1].Value);
        m = Regex.Match(rawUa, @"\bFirefox/(\d+)", RegexOptions.None, TimeSpan.FromMilliseconds(50));
        if (m.Success) return ("Firefox", "Firefox " + m.Groups[1].Value);
        m = Regex.Match(rawUa, @"\bCriOS/(\d+)", RegexOptions.None, TimeSpan.FromMilliseconds(50));
        if (m.Success) return ("Chromium", "Chrome iOS " + m.Groups[1].Value);
        m = Regex.Match(rawUa, @"\bChrome/(\d+)", RegexOptions.None, TimeSpan.FromMilliseconds(50));
        if (m.Success) return ("Chromium", "Chrome " + m.Groups[1].Value);
        m = Regex.Match(rawUa, @"\bVersion/(\d+)(?:\.\d+)*.*Safari/", RegexOptions.None, TimeSpan.FromMilliseconds(50));
        if (m.Success) return ("Safari", "Safari " + m.Groups[1].Value);
        // Already normalized form ("Edge 131", "Chrome 131", "Firefox 133", "Safari 18")
        m = Regex.Match(rawUa.Trim(), @"^(Edge|Chrome|Opera|Brave|Firefox|Safari|Chromium)(?:\s+(\d+))?", RegexOptions.IgnoreCase, TimeSpan.FromMilliseconds(50));
        if (m.Success)
        {
            string b = m.Groups[1].Value;
            string fam = b.Equals("Firefox", StringComparison.OrdinalIgnoreCase) ? "Firefox"
                : b.Equals("Safari", StringComparison.OrdinalIgnoreCase) ? "Safari" : "Chromium";
            return (fam, m.Groups[2].Success ? $"{b} {m.Groups[2].Value}" : b);
        }
        return ("Other", "Other");
    }

    public static bool IsStartupOrLoadingScreen(string? screen) =>
        string.IsNullOrWhiteSpace(screen) || startupScreens.Contains(screen.Trim());

    /// <summary>ISO-8601 UTC week window [Monday 00:00:00 UTC, next Monday 00:00:00 UTC).</summary>
    public static (string windowId, long startMs, long endMs) WeekWindowFor(long unixMs)
    {
        var dt = DateTimeOffset.FromUnixTimeMilliseconds(unixMs).UtcDateTime;
        int diff = ((int)dt.DayOfWeek + 6) % 7; // Monday = 0
        var monday = new DateTimeOffset(dt.Date.AddDays(-diff), TimeSpan.Zero);
        var nextMonday = monday.AddDays(7);
        int week = ISOWeek.GetWeekOfYear(monday.UtcDateTime);
        int year = ISOWeek.GetYear(monday.UtcDateTime);
        return ($"{year}-W{week:D2}", monday.ToUnixTimeMilliseconds(), nextMonday.ToUnixTimeMilliseconds());
    }

    public static bool ValidateWindowPayload(JObject item, out string? reason)
    {
        reason = null;
        double? dur = item["dur"]?.Type is JTokenType.Integer or JTokenType.Float ? item["dur"]!.Value<double>() : null;
        if (dur is null || !double.IsFinite(dur.Value) || dur.Value <= 0 || dur.Value > 600_000)
        {
            reason = "invalid_duration";
            return false;
        }
        if (item["per"] is JToken perTok && perTok.Type is JTokenType.Integer or JTokenType.Float)
        {
            double per = perTok.Value<double>();
            if (!double.IsFinite(per) || per <= 0.5 || per > 500)
            {
                reason = "invalid_period";
                return false;
            }
        }
        if (item["th"] is JObject th)
        {
            foreach (string chName in new[] { "draw", "update", "audio", "input" })
            {
                if (th[chName] is not JObject ch) continue;
                foreach (string field in new[] { "n", "is", "im", "ws", "wm", "pres", "empty", "late" })
                {
                    if (ch[field] is JToken tok && tok.Type is JTokenType.Integer or JTokenType.Float)
                    {
                        double v = tok.Value<double>();
                        if (!double.IsFinite(v) || v < 0 || v > 1e9)
                        {
                            reason = $"invalid_{chName}_{field}";
                            return false;
                        }
                    }
                }
                foreach (string hName in new[] { "ih", "wh" })
                {
                    if (ch[hName] is JArray arr)
                    {
                        if (arr.Count > BUCKET_COUNT) { reason = $"invalid_{chName}_{hName}_len"; return false; }
                        long sum = 0;
                        foreach (var el in arr)
                        {
                            if (el.Type != JTokenType.Integer) { reason = $"invalid_{chName}_{hName}_type"; return false; }
                            long v = el.Value<long>();
                            if (v < 0 || v > 1_000_000) { reason = $"invalid_{chName}_{hName}_val"; return false; }
                            sum += v;
                        }
                        if (ch["n"]?.Type == JTokenType.Integer && sum > ch["n"]!.Value<long>() + 4)
                        {
                            reason = $"invalid_{chName}_{hName}_sum";
                            return false;
                        }
                    }
                }
            }
        }
        return true;
    }

    /// <summary>Checks whether a stored window qualifies for sustained gameplay/menu aggregation.</summary>
    public static (bool valid, string workload, string? exclusionReason) ClassifyWindowForAggregation(JObject w, double? playCol, double? hiddenCol)
    {
        if ((hiddenCol ?? 0) != 0 || (w["js"]?["hidden"]?.Value<double?>() ?? 0) != 0)
            return (false, "excluded", "background_tab");

        string? scr = w["scr"]?.Value<string>();
        if (IsStartupOrLoadingScreen(scr))
            return (false, "startup_transition", "startup_or_loading");

        double dur = w["dur"]?.Value<double?>() ?? 0;
        if (!double.IsFinite(dur) || dur < 5000 || dur > 15000)
            return (false, "excluded", "abnormal_window_duration");

        double per = w["per"]?.Value<double?>() ?? 0;
        if (!double.IsFinite(per) || per <= 0.5 || per > 120)
            return (false, "excluded", "invalid_refresh_period");

        var draw = w["th"]?["draw"] as JObject;
        if (draw == null) return (false, "excluded", "missing_draw_metrics");

        if ((draw["resume"]?.Value<long?>() ?? 0) > 0)
            return (false, "excluded", "resumed_from_suspension");

        long frames = draw["n"]?.Value<long?>() ?? 0;
        double intervalSum = draw["is"]?.Value<double?>() ?? 0;
        if (frames <= 0 || !double.IsFinite(intervalSum) || intervalSum <= 0)
            return (false, "excluded", "empty_timing_sample");

        // Severe browser throttling (<10 fps when display period <= 35ms)
        double fps = frames / (dur / 1000.0);
        if (per <= 35 && fps < 10)
            return (false, "excluded", "browser_throttled");

        // Verify histogram exists and has positive counts
        var ih = draw["ih"] as JArray;
        if (ih == null || ih.Count == 0 || ih.Count > BUCKET_COUNT)
            return (false, "excluded", "missing_histogram");

        long hSum = 0;
        foreach (var t in ih)
        {
            long v = t.Value<long>();
            if (v < 0) return (false, "excluded", "invalid_histogram");
            hSum += v;
        }
        if (hSum <= 0) return (false, "excluded", "empty_histogram");

        bool isGameplay = (playCol ?? w["play"]?.Value<double?>() ?? 0) >= 0.5;
        return (true, isGameplay ? "gameplay" : "menu", null);
    }

    public static void AddHistogram(long[] target, JArray? src)
    {
        if (src == null) return;
        int len = Math.Min(target.Length, src.Count);
        for (int i = 0; i < len; i++)
        {
            long v = src[i].Type == JTokenType.Integer ? src[i].Value<long>() : 0;
            if (v > 0) target[i] += v;
        }
    }

    public static void AddHistogram(long[] target, long[] src)
    {
        int len = Math.Min(target.Length, src.Length);
        for (int i = 0; i < len; i++)
            if (src[i] > 0) target[i] += src[i];
    }

    public static JObject? HistogramPercentile(long[] hist, double fraction)
    {
        long total = 0;
        for (int i = 0; i < hist.Length; i++) total += hist[i];
        if (total <= 0) return null;
        long target = (long)Math.Ceiling(total * fraction);
        if (target < 1) target = 1;
        long count = 0;
        for (int i = 0; i < hist.Length; i++)
        {
            count += hist[i];
            if (count >= target)
            {
                double lower = i == 0 ? 0 : Edges[i - 1];
                double? upper = i < Edges.Length ? Edges[i] : null;
                return new JObject { ["lower"] = lower, ["upper"] = upper };
            }
        }
        return null;
    }

    /// <summary>Slow-frame distribution derived directly from merged 26-bucket draw histogram.</summary>
    public static JObject SlowFrameDistribution(long[] hist)
    {
        long total = 0, le8 = 0, ms8to17 = 0, ms17to33 = 0, gt33 = 0;
        for (int i = 0; i < hist.Length; i++)
        {
            long n = hist[i];
            if (n <= 0) continue;
            total += n;
            // Edges: [0]=0.25 ... [9]=8, [14]=17, [17]=33
            if (i <= 9) le8 += n;
            else if (i <= 14) ms8to17 += n;
            else if (i <= 17) ms17to33 += n;
            else gt33 += n;
        }
        if (total <= 0)
            return new JObject { ["le8msPct"] = 0, ["ms8to17Pct"] = 0, ["ms17to33Pct"] = 0, ["gt33msPct"] = 0 };
        return new JObject
        {
            ["le8msPct"] = Math.Round(100.0 * le8 / total, 1),
            ["ms8to17Pct"] = Math.Round(100.0 * ms8to17 / total, 1),
            ["ms17to33Pct"] = Math.Round(100.0 * ms17to33 / total, 1),
            ["gt33msPct"] = Math.Round(100.0 * gt33 / total, 1),
        };
    }

    /// <summary>Rounded sample-size band so public endpoints never reveal exact session counts.</summary>
    public static string SampleSizeRange(long sessions) => sessions switch
    {
        < 30 => "suppressed",
        < 50 => "30–49",
        < 100 => "50–99",
        < 250 => "100–249",
        < 500 => "250–499",
        < 1000 => "500–999",
        < 2500 => "1,000–2,499",
        < 5000 => "2,500–4,999",
        _ => "5,000+",
    };
}
