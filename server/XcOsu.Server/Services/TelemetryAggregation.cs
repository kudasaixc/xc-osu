// xc-osu! server: privacy-preserving fixed-window community aggregation (Layer A) + private admin diagnostics (Layer C). xc softworks (kudasaixc)

using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Npgsql;
using XcOsu.Server.Data;

namespace XcOsu.Server.Services;

public sealed class TelemetryAggregation : IDisposable
{
    private readonly Db db;
    private readonly TelemetryOptions options;
    private readonly ILogger<TelemetryAggregation> log;
    private readonly Timer aggregateTimer;
    private readonly object runLock = new object();

    public TelemetryAggregation(Db db, TelemetryOptions options, ILogger<TelemetryAggregation> log)
    {
        this.db = db;
        this.options = options;
        this.log = log;
        // Run fixed-window aggregation shortly after boot, then hourly (never live-updating counters).
        aggregateTimer = new Timer(_ => RunAggregation(), null, TimeSpan.FromMinutes(1), TimeSpan.FromHours(1));
    }

    public readonly record struct AggregationRunResult(int WindowsProcessed, int PublishedCohorts, int SuppressedCohorts);

    private sealed class SessionRollup
    {
        public string Sid = "";
        public string? ContributorBucket;
        public string GpuCategory = "other_supported";
        public string ResolutionBucket = "unknown";
        public string RefreshBucket = "unknown";
        public double Seconds;
        public long Windows;
        public long Frames;
        public long Presented;
        public long Late;
        public double IntervalSum;
        public long UpdateFrames;
        public readonly long[] DrawHist = new long[TelemetryClassifier.BUCKET_COUNT];
        public readonly long[] UpdateHist = new long[TelemetryClassifier.BUCKET_COUNT];
    }

    private sealed class CohortAccum
    {
        public string Workload = "";
        public string Dimension = "";
        public string Category = "";
        public readonly HashSet<string> Sessions = new();
        public readonly HashSet<string> Contributors = new();
        public long Windows;
        public double Seconds;
        public long Frames;
        public long Presented;
        public long Late;
        public double IntervalSum;
        public long UpdateFrames;
        public readonly long[] DrawHist = new long[TelemetryClassifier.BUCKET_COUNT];
        public readonly long[] UpdateHist = new long[TelemetryClassifier.BUCKET_COUNT];
        public bool Suppressed = true;
        public string? SuppressionReason;
    }

    /// <summary>
    /// Aggregates all closed fixed UTC week windows (window_end &lt;= now) into tm_public_windows / tm_public_cohorts.
    /// Open windows in progress are NEVER aggregated for public release.
    /// Enforces minimum distinct contributors, minimum qualifying sessions, minimum observation durations,
    /// and complementary suppression to prevent aggregate differencing attacks.
    /// </summary>
    public AggregationRunResult RunAggregation(long? nowMsOverride = null)
    {
        long nowMs = nowMsOverride ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        lock (runLock)
        {
            int windowsProcessed = 0, totalPublished = 0, totalSuppressed = 0;
            try
            {
                using var c = db.Open();
                var (_, currentWeekStart, _) = TelemetryClassifier.WeekWindowFor(nowMs);

                // Find distinct closed UTC week windows that have raw windows in the DB.
                var minMax = c.Query("SELECT MIN(at), MAX(at) FROM tm_windows WHERE at < @cut",
                    r => (min: r.IsDBNull(0) ? (long?)null : r.GetInt64(0), max: r.IsDBNull(1) ? (long?)null : r.GetInt64(1)),
                    ("@cut", currentWeekStart)).FirstOrDefault();

                var closedWeeks = new List<(string windowId, long startMs, long endMs)>();
                if (minMax.min is long minAt && minMax.max is long maxAt)
                {
                    var (_, firstStart, _) = TelemetryClassifier.WeekWindowFor(minAt);
                    long cursor = firstStart;
                    while (cursor < currentWeekStart && cursor <= maxAt)
                    {
                        var w = TelemetryClassifier.WeekWindowFor(cursor);
                        if (w.endMs <= currentWeekStart) closedWeeks.Add(w);
                        cursor = w.endMs;
                    }
                }

                foreach (var (windowId, startMs, endMs) in closedWeeks)
                {
                    var (pub, sup) = aggregateWindow(c, windowId, startMs, endMs, nowMs);
                    windowsProcessed++;
                    totalPublished += pub;
                    totalSuppressed += sup;
                }

                long finished = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                c.Exec("""
                    INSERT INTO tm_job_runs (job_type, started_at, finished_at, status, rows_processed, rows_deleted, details)
                    VALUES ('public_aggregation', @st, @fn, 'ok', @proc, 0, @det)
                    """,
                    ("@st", nowMs), ("@fn", finished), ("@proc", windowsProcessed),
                    ("@det", JsonConvert.SerializeObject(new
                    {
                        windowsProcessed,
                        publishedCohorts = totalPublished,
                        suppressedCohorts = totalSuppressed,
                        minContributors = options.MinContributors,
                        minSessions = options.MinSessions,
                        publicationDelayHours = options.PublicationDelayHours,
                    })));

                return new AggregationRunResult(windowsProcessed, totalPublished, totalSuppressed);
            }
            catch (Exception e)
            {
                log.LogWarning(e, "telemetry aggregation failed");
                try
                {
                    using var c = db.Open();
                    c.Exec("INSERT INTO tm_job_runs (job_type, started_at, finished_at, status, details) VALUES ('public_aggregation', @st, @fn, 'error', @det)",
                        ("@st", nowMs), ("@fn", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()),
                        ("@det", e.Message.Length > 500 ? e.Message[..500] : e.Message));
                }
                catch { }
                return new AggregationRunResult(0, 0, 0);
            }
        }
    }

    private (int published, int suppressed) aggregateWindow(NpgsqlConnection c, string windowId, long startMs, long endMs, long nowMs)
    {
        var sessionRollups = new Dictionary<(string sid, string workload), SessionRollup>();

        using (var cmd = new NpgsqlCommand("""
            SELECT w.sid, w.play, w.hidden, w.data,
                   s.contributor_bucket, s.gpu, s.gpu_category, s.resolution_bucket, s.refresh_bucket, s.refresh, s.info
            FROM tm_windows w
            JOIN tm_sessions s ON s.sid = w.sid
            WHERE w.at >= @s AND w.at < @e
            """, c))
        {
            cmd.Parameters.AddWithValue("@s", startMs);
            cmd.Parameters.AddWithValue("@e", endMs);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                string sid = r.GetString(0);
                double? playCol = r.IsDBNull(1) ? null : r.GetDouble(1);
                double? hiddenCol = r.IsDBNull(2) ? null : r.GetDouble(2);
                string dataJson = r.GetString(3);
                string? contrib = r.IsDBNull(4) ? null : r.GetString(4);
                string? gpu = r.IsDBNull(5) ? null : r.GetString(5);
                string? gpuCat = r.IsDBNull(6) ? null : r.GetString(6);
                string? resBucket = r.IsDBNull(7) ? null : r.GetString(7);
                string? refBucket = r.IsDBNull(8) ? null : r.GetString(8);
                double? refresh = r.IsDBNull(9) ? null : r.GetDouble(9);
                string? infoJson = r.IsDBNull(10) ? null : r.GetString(10);

                JObject w;
                try { w = JObject.Parse(dataJson); }
                catch { continue; }

                var (valid, workload, _) = TelemetryClassifier.ClassifyWindowForAggregation(w, playCol, hiddenCol);
                if (!valid || workload is not ("gameplay" or "menu")) continue;

                var key = (sid, workload);
                if (!sessionRollups.TryGetValue(key, out var sr))
                {
                    if (string.IsNullOrWhiteSpace(gpuCat)) gpuCat = TelemetryClassifier.ClassifyGpuCategory(gpu);
                    if (string.IsNullOrWhiteSpace(resBucket) || resBucket == "unknown")
                    {
                        try
                        {
                            var hw = JObject.Parse(infoJson ?? "{}")["hw"] as JObject;
                            resBucket = TelemetryClassifier.ClassifyResolutionBucket(
                                hw?["width"]?.Value<double?>(), hw?["height"]?.Value<double?>(), hw?["dpr"]?.Value<double?>());
                        }
                        catch { resBucket = "unknown"; }
                    }
                    if (string.IsNullOrWhiteSpace(refBucket) || refBucket == "unknown")
                    {
                        double? per = w["per"]?.Value<double?>();
                        double? estHz = refresh is > 10 ? refresh : (per is > 0.5 ? 1000.0 / per.Value : null);
                        refBucket = TelemetryClassifier.ClassifyRefreshBucket(estHz);
                    }

                    sr = new SessionRollup
                    {
                        Sid = sid,
                        ContributorBucket = string.IsNullOrWhiteSpace(contrib) ? null : contrib,
                        GpuCategory = gpuCat!,
                        ResolutionBucket = resBucket!,
                        RefreshBucket = refBucket!,
                    };
                    sessionRollups[key] = sr;
                }

                var draw = (JObject)w["th"]!["draw"]!;
                var upd = w["th"]?["update"] as JObject;
                sr.Windows++;
                sr.Seconds += (w["dur"]?.Value<double?>() ?? 0) / 1000.0;
                sr.Frames += draw["n"]?.Value<long?>() ?? 0;
                sr.Presented += draw["pres"]?.Value<long?>() ?? 0;
                sr.Late += draw["late"]?.Value<long?>() ?? 0;
                sr.IntervalSum += draw["is"]?.Value<double?>() ?? 0;
                sr.UpdateFrames += upd?["n"]?.Value<long?>() ?? 0;
                TelemetryClassifier.AddHistogram(sr.DrawHist, draw["ih"] as JArray);
                TelemetryClassifier.AddHistogram(sr.UpdateHist, upd?["wh"] as JArray);
            }
        }

        // Only single-dimension cohorts (no arbitrary multi-dimensional cross-filtering) to prevent contributor isolation.
        var cohorts = new Dictionary<(string workload, string dimension, string category), CohortAccum>();
        var qualifyingSessionsAll = new HashSet<string>();

        void addToCohort(string workload, string dimension, string category, SessionRollup sr)
        {
            if (string.IsNullOrWhiteSpace(category) || category == "unknown") return;
            var k = (workload, dimension, category);
            if (!cohorts.TryGetValue(k, out var acc))
            {
                acc = new CohortAccum { Workload = workload, Dimension = dimension, Category = category };
                cohorts[k] = acc;
            }
            acc.Sessions.Add(sr.Sid);
            if (!string.IsNullOrWhiteSpace(sr.ContributorBucket))
                acc.Contributors.Add(sr.ContributorBucket);
            acc.Windows += sr.Windows;
            acc.Seconds += sr.Seconds;
            acc.Frames += sr.Frames;
            acc.Presented += sr.Presented;
            acc.Late += sr.Late;
            acc.IntervalSum += sr.IntervalSum;
            acc.UpdateFrames += sr.UpdateFrames;
            TelemetryClassifier.AddHistogram(acc.DrawHist, sr.DrawHist);
            TelemetryClassifier.AddHistogram(acc.UpdateHist, sr.UpdateHist);
        }

        foreach (var ((_, workload), sr) in sessionRollups)
        {
            int minSec = workload == "gameplay" ? options.MinQualifyingGameplaySeconds : options.MinQualifyingMenuSeconds;
            if (sr.Seconds < minSec) continue;
            qualifyingSessionsAll.Add(sr.Sid);

            addToCohort(workload, "hardware", sr.GpuCategory, sr);
            addToCohort(workload, "resolution", sr.ResolutionBucket, sr);
            addToCohort(workload, "refresh", sr.RefreshBucket, sr);
        }

        // Apply primary privacy thresholds (minimum distinct contributors AND minimum qualifying sessions).
        foreach (var acc in cohorts.Values)
        {
            if (acc.Contributors.Count < options.MinContributors)
            {
                acc.Suppressed = true;
                acc.SuppressionReason = acc.Contributors.Count == 0 ? "unverified_contributors" : "insufficient_contributors";
            }
            else if (acc.Sessions.Count < options.MinSessions)
            {
                acc.Suppressed = true;
                acc.SuppressionReason = "insufficient_sessions";
            }
            else
            {
                acc.Suppressed = false;
                acc.SuppressionReason = null;
            }
        }

        // Complementary suppression (anti-differencing): if a (workload, dimension) partition has exactly 1 suppressed
        // cohort alongside published cohorts, also suppress the smallest published cohort in that partition so
        // cross-dimension totals or prior snapshots cannot recover the single suppressed cohort by subtraction.
        foreach (var group in cohorts.Values.GroupBy(x => (x.Workload, x.Dimension)))
        {
            var suppressedList = group.Where(x => x.Suppressed).ToList();
            var publishedList = group.Where(x => !x.Suppressed).ToList();
            if (suppressedList.Count == 1 && publishedList.Count >= 1)
            {
                // If there are multiple dimensions with totals, suppressing the smallest companion prevents exact differencing.
                var smallest = publishedList.OrderBy(x => x.Sessions.Count).ThenBy(x => x.Contributors.Count).First();
                smallest.Suppressed = true;
                smallest.SuppressionReason = "complementary_suppression";
            }
        }

        int publishedCount = cohorts.Values.Count(x => !x.Suppressed);
        int suppressedCount = cohorts.Values.Count(x => x.Suppressed);
        long publishAfter = endMs + options.PublicationDelayHours * 3600_000L;
        string status = publishedCount == 0 ? "suppressed" : nowMs >= publishAfter ? "published" : "delayed";

        using var tx = c.BeginTransaction();
        c.Exec("""
            INSERT INTO tm_public_windows (window_id, window_start, window_end, publish_after, aggregated_at, status,
                                           total_qualifying_sessions, total_suppressed_cohorts, config_json)
            VALUES (@id, @st, @en, @pa, @ag, @status, @qs, @sc, @cfg)
            ON CONFLICT (window_id) DO UPDATE SET
                publish_after = EXCLUDED.publish_after,
                aggregated_at = EXCLUDED.aggregated_at,
                status = EXCLUDED.status,
                total_qualifying_sessions = EXCLUDED.total_qualifying_sessions,
                total_suppressed_cohorts = EXCLUDED.total_suppressed_cohorts,
                config_json = EXCLUDED.config_json
            """,
            ("@id", windowId), ("@st", startMs), ("@en", endMs), ("@pa", publishAfter), ("@ag", nowMs),
            ("@status", status), ("@qs", qualifyingSessionsAll.Count), ("@sc", suppressedCount),
            ("@cfg", JsonConvert.SerializeObject(new
            {
                minContributors = options.MinContributors,
                minSessions = options.MinSessions,
                publicationDelayHours = options.PublicationDelayHours,
                minGameplaySeconds = options.MinQualifyingGameplaySeconds,
                minMenuSeconds = options.MinQualifyingMenuSeconds,
            })));

        c.Exec("DELETE FROM tm_public_cohorts WHERE window_id = @id", ("@id", windowId));

        foreach (var acc in cohorts.Values)
        {
            c.Exec("""
                INSERT INTO tm_public_cohorts (window_id, workload, dimension, category, qualifying_sessions, distinct_contributors,
                                               qualifying_windows, qualifying_seconds, frame_count, presented_frames, late_frames,
                                               draw_interval_sum, update_frames, draw_hist, update_hist, suppressed, suppression_reason)
                VALUES (@wid, @wl, @dim, @cat, @qs, @dc, @qw, @qsec, @fc, @pf, @lf, @dis, @uf, @dh, @uh, @sup, @sr)
                """,
                ("@wid", windowId), ("@wl", acc.Workload), ("@dim", acc.Dimension), ("@cat", acc.Category),
                ("@qs", acc.Sessions.Count), ("@dc", acc.Contributors.Count), ("@qw", acc.Windows),
                ("@qsec", Math.Round(acc.Seconds, 2)), ("@fc", acc.Frames), ("@pf", acc.Presented),
                ("@lf", acc.Late), ("@dis", Math.Round(acc.IntervalSum, 2)), ("@uf", acc.UpdateFrames),
                ("@dh", JsonConvert.SerializeObject(acc.DrawHist)), ("@uh", JsonConvert.SerializeObject(acc.UpdateHist)),
                ("@sup", acc.Suppressed ? (short)1 : (short)0), ("@sr", acc.SuppressionReason));
        }

        // Once the window is past its publication delay and finalized, mark its ephemeral salt finalized so retention wipes it.
        if (nowMs >= publishAfter)
            c.Exec("UPDATE tm_window_salts SET finalized_at = COALESCE(finalized_at, @n) WHERE window_id = @w", ("@n", nowMs), ("@w", windowId));

        tx.Commit();
        return (publishedCount, suppressedCount);
    }

    // ------------------------------------------------------------------ Layer A: Public sanitized DTO builder

    /// <summary>
    /// Returns ONLY strictly allowlisted, delayed, threshold-passing public community aggregates.
    /// Never leaks exact session counts, exact contributor counts, suppressed counts, timestamps, GPUs, or build hashes.
    /// </summary>
    public JObject GetPublicCommunityPerformance(string? workloadFilter = null, string? dimensionFilter = null, long? nowMsOverride = null)
    {
        long nowMs = nowMsOverride ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        string? wl = workloadFilter is "gameplay" or "menu" ? workloadFilter : null;
        string? dim = dimensionFilter is "hardware" or "resolution" or "refresh" ? dimensionFilter : null;

        using var c = db.Open();
        // Select ONLY the latest closed window whose publication delay has elapsed and that has at least one unsuppressed cohort.
        var win = c.Query("""
            SELECT w.window_id, w.window_start, w.window_end, w.aggregated_at
            FROM tm_public_windows w
            WHERE w.publish_after <= @now
              AND EXISTS (SELECT 1 FROM tm_public_cohorts pc WHERE pc.window_id = w.window_id AND pc.suppressed = 0)
            ORDER BY w.window_end DESC
            LIMIT 1
            """,
            r => (id: r.GetString(0), start: r.GetInt64(1), end: r.GetInt64(2), agg: r.GetInt64(3)),
            ("@now", nowMs)).FirstOrDefault();

        var thresholdsDto = new JObject
        {
            ["minContributors"] = options.MinContributors,
            ["minSessions"] = options.MinSessions,
            ["publicationDelayHours"] = options.PublicationDelayHours,
            ["minGameplayObservationSeconds"] = options.MinQualifyingGameplaySeconds,
        };

        var result = new JObject
        {
            ["schemaVersion"] = 2,
            ["source"] = "privacy_preserving_community_telemetry",
            ["thresholds"] = thresholdsDto,
            ["disclaimer"] = new JObject
            {
                ["en"] = "Aggregated from opt-in sessions only. Real-world performance depends on hardware, browser, settings and beatmap workload.",
                ["fr"] = "Agrégé uniquement à partir de sessions volontaires. Les performances réelles dépendent du matériel, du navigateur, des réglages et de la charge de jeu.",
            },
        };

        if (string.IsNullOrEmpty(win.id))
        {
            result["status"] = "insufficient_data";
            result["emptyMessage"] = "Not enough community data to publish reliable, privacy-preserving statistics yet.";
            result["aggregationWindow"] = null;
            result["cohorts"] = new JArray();
            return result;
        }

        var rows = c.Query("""
            SELECT workload, dimension, category, qualifying_sessions, qualifying_seconds, frame_count,
                   presented_frames, late_frames, draw_interval_sum, update_frames, draw_hist, update_hist
            FROM tm_public_cohorts
            WHERE window_id = @wid AND suppressed = 0
              AND (@wl::text IS NULL OR workload = @wl)
              AND (@dim::text IS NULL OR dimension = @dim)
            ORDER BY workload, dimension, category
            """,
            r =>
            {
                long sessions = r.GetInt64(3);
                double sec = r.GetDouble(4);
                long frames = r.GetInt64(5);
                long presented = r.GetInt64(6);
                long late = r.GetInt64(7);
                double intervalSum = r.GetDouble(8);
                long updFrames = r.GetInt64(9);
                var drawHist = JsonConvert.DeserializeObject<long[]>(r.GetString(10)) ?? new long[TelemetryClassifier.BUCKET_COUNT];
                var updHist = JsonConvert.DeserializeObject<long[]>(r.GetString(11)) ?? new long[TelemetryClassifier.BUCKET_COUNT];

                long histTotal = drawHist.Sum();
                double? meanMs = histTotal > 0 ? Math.Round(intervalSum / histTotal, 2) : null;
                double? renderCadenceHz = meanMs is > 0 ? Math.Round(1000.0 / meanMs.Value, 1) : null;
                double? presentedFps = sec > 0 ? Math.Round(presented / sec, 1) : null;
                double? updateHz = sec > 0 ? Math.Round(updFrames / sec, 1) : null;
                double stabilityPct = frames > 0 ? Math.Round(100.0 * Math.Max(0, frames - late) / frames, 1) : 0;

                // STRICT PUBLIC ALLOWLIST DTO — never includes exact sessions, exact contributors, exact seconds, build, GPU model, or timestamps.
                return new JObject
                {
                    ["workload"] = r.GetString(0),
                    ["dimension"] = r.GetString(1),
                    ["category"] = r.GetString(2),
                    ["sampleSizeRange"] = TelemetryClassifier.SampleSizeRange(sessions),
                    ["typicalRenderCadenceHz"] = renderCadenceHz,
                    ["typicalPresentedFps"] = presentedFps,
                    ["typicalUpdateHz"] = updateHz,
                    ["medianFrameTimeMsRange"] = TelemetryClassifier.HistogramPercentile(drawHist, 0.50),
                    ["p95FrameTimeMsRange"] = TelemetryClassifier.HistogramPercentile(drawHist, 0.95),
                    ["p99FrameTimeMsRange"] = TelemetryClassifier.HistogramPercentile(drawHist, 0.99),
                    ["updateWorkP99MsRange"] = TelemetryClassifier.HistogramPercentile(updHist, 0.99),
                    ["slowFrameDistribution"] = TelemetryClassifier.SlowFrameDistribution(drawHist),
                    ["performanceStabilityPct"] = stabilityPct,
                };
            },
            ("@wid", win.id), ("@wl", wl), ("@dim", dim));

        if (rows.Count == 0)
        {
            result["status"] = "insufficient_data";
            result["emptyMessage"] = "Not enough community data to publish reliable, privacy-preserving statistics yet.";
            result["aggregationWindow"] = null;
            result["cohorts"] = new JArray();
            return result;
        }

        result["status"] = "published";
        result["aggregationWindow"] = new JObject
        {
            ["label"] = win.id,
            ["startDate"] = DateTimeOffset.FromUnixTimeMilliseconds(win.start).UtcDateTime.ToString("yyyy-MM-dd"),
            ["endDate"] = DateTimeOffset.FromUnixTimeMilliseconds(win.end).UtcDateTime.ToString("yyyy-MM-dd"),
        };
        result["cohorts"] = new JArray(rows);
        return result;
    }

    // ------------------------------------------------------------------ Layer C: Private Admin Telemetry Queries

    public JObject GetAdminOverview()
    {
        using var c = db.Open();
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        long d7 = DateTimeOffset.UtcNow.AddDays(-7).ToUnixTimeMilliseconds();
        long d30 = DateTimeOffset.UtcNow.AddDays(-30).ToUnixTimeMilliseconds();

        var totals = c.Query("""
            SELECT COUNT(*), MIN(first_seen), MAX(last_seen),
                   COUNT(*) FILTER (WHERE last_seen >= @d7),
                   COUNT(*) FILTER (WHERE hw_accel_failed = 1 AND last_seen >= @d30),
                   COUNT(DISTINCT contributor_bucket) FILTER (WHERE contributor_bucket IS NOT NULL AND last_seen >= @d7)
            FROM tm_sessions
            """,
            r => new JObject
            {
                ["totalSessions"] = r.GetInt64(0),
                ["oldestSessionAt"] = r.IsDBNull(1) ? null : DateTimeOffset.FromUnixTimeMilliseconds(r.GetInt64(1)).ToString("O"),
                ["newestSessionAt"] = r.IsDBNull(2) ? null : DateTimeOffset.FromUnixTimeMilliseconds(r.GetInt64(2)).ToString("O"),
                ["sessionsLast7d"] = r.GetInt64(3),
                ["hwAccelFailures30d"] = r.GetInt64(4),
                ["distinctContributors7d"] = r.GetInt64(5),
            }, ("@d7", d7), ("@d30", d30)).Single();

        long windowCount = c.Scalar<long>("SELECT COUNT(*) FROM tm_windows");
        long eventCount = c.Scalar<long>("SELECT COUNT(*) FROM tm_events");
        long crashes7d = c.Scalar<long>("SELECT COUNT(*) FROM tm_events WHERE kind IN ('crash', 'unclean-exit') AND at >= @d7", ("@d7", d7));
        long contextLost7d = c.Scalar<long>("SELECT COUNT(*) FROM tm_events WHERE kind = 'context-lost' AND at >= @d7", ("@d7", d7));
        long payloadBytes = c.Scalar<long>("SELECT (SELECT COALESCE(SUM(octet_length(data)), 0) FROM tm_windows) + (SELECT COALESCE(SUM(octet_length(data)), 0) FROM tm_events)");
        long activeSalts = c.Scalar<long>("SELECT COUNT(*) FROM tm_window_salts");

        // Aggregate adoption context (server-side counts only; never links telemetry to accounts).
        long activeAccountSessions7d = c.Scalar<long>("SELECT COUNT(*) FROM scores WHERE ended_at >= @t",
            ("@t", DateTimeOffset.UtcNow.AddDays(-7).ToString("O")));

        var ingestDays = c.Query("""
            SELECT day_utc, accepted_batches, rejected_batches, invalid_payloads, flood_rejections,
                   accepted_windows, invalid_windows_dropped, accepted_events, bytes_ingested
            FROM tm_ingest_stats ORDER BY day_utc DESC LIMIT 14
            """,
            r => new JObject
            {
                ["dayUtc"] = r.GetString(0), ["acceptedBatches"] = r.GetInt64(1), ["rejectedBatches"] = r.GetInt64(2),
                ["invalidPayloads"] = r.GetInt64(3), ["floodRejections"] = r.GetInt64(4),
                ["acceptedWindows"] = r.GetInt64(5), ["invalidWindowsDropped"] = r.GetInt64(6),
                ["acceptedEvents"] = r.GetInt64(7), ["bytesIngested"] = r.GetInt64(8),
            });

        var recentJobs = c.Query("""
            SELECT id, job_type, started_at, finished_at, status, rows_processed, rows_deleted, details
            FROM tm_job_runs ORDER BY id DESC LIMIT 20
            """,
            r => new JObject
            {
                ["id"] = r.GetInt64(0), ["jobType"] = r.GetString(1),
                ["startedAt"] = DateTimeOffset.FromUnixTimeMilliseconds(r.GetInt64(2)).ToString("O"),
                ["finishedAt"] = r.IsDBNull(3) ? null : DateTimeOffset.FromUnixTimeMilliseconds(r.GetInt64(3)).ToString("O"),
                ["status"] = r.GetString(4), ["rowsProcessed"] = r.GetInt64(5), ["rowsDeleted"] = r.GetInt64(6),
                ["details"] = r.IsDBNull(7) ? null : r.GetString(7),
            });

        var pubWindows = c.Query("""
            SELECT window_id, window_start, window_end, publish_after, aggregated_at, status,
                   total_qualifying_sessions, total_suppressed_cohorts,
                   (SELECT COUNT(*) FROM tm_public_cohorts pc WHERE pc.window_id = tm_public_windows.window_id AND pc.suppressed = 0)
            FROM tm_public_windows ORDER BY window_end DESC LIMIT 12
            """,
            r => new JObject
            {
                ["windowId"] = r.GetString(0),
                ["startDate"] = DateTimeOffset.FromUnixTimeMilliseconds(r.GetInt64(1)).UtcDateTime.ToString("yyyy-MM-dd"),
                ["endDate"] = DateTimeOffset.FromUnixTimeMilliseconds(r.GetInt64(2)).UtcDateTime.ToString("yyyy-MM-dd"),
                ["publishAfter"] = DateTimeOffset.FromUnixTimeMilliseconds(r.GetInt64(3)).ToString("O"),
                ["aggregatedAt"] = DateTimeOffset.FromUnixTimeMilliseconds(r.GetInt64(4)).ToString("O"),
                ["status"] = r.GetString(5),
                ["qualifyingSessions"] = r.GetInt64(6),
                ["suppressedCohorts"] = r.GetInt32(7),
                ["publishedCohorts"] = r.GetInt64(8),
                ["delayElapsed"] = now >= r.GetInt64(3),
            });

        return new JObject
        {
            ["generatedAt"] = DateTimeOffset.FromUnixTimeMilliseconds(now).ToString("O"),
            ["totals"] = totals,
            ["storage"] = new JObject
            {
                ["windowsCount"] = windowCount,
                ["eventsCount"] = eventCount,
                ["payloadBytes"] = payloadBytes,
                ["maxDbBytes"] = options.MaxDbBytes,
                ["activeEphemeralSalts"] = activeSalts,
            },
            ["stability7d"] = new JObject
            {
                ["crashesAndUncleanExits"] = crashes7d,
                ["webglContextLost"] = contextLost7d,
                ["scoresSubmittedLast7d"] = activeAccountSessions7d,
            },
            ["policy"] = new JObject
            {
                ["retentionDays"] = options.RetentionDays,
                ["aggregateRetentionDays"] = options.AggregateRetentionDays,
                ["minContributors"] = options.MinContributors,
                ["minSessions"] = options.MinSessions,
                ["publicationDelayHours"] = options.PublicationDelayHours,
                ["minQualifyingGameplaySeconds"] = options.MinQualifyingGameplaySeconds,
                ["maxBatchesPerSessionPerMinute"] = options.MaxBatchesPerSessionPerMinute,
            },
            ["ingestionDaily"] = new JArray(ingestDays),
            ["recentJobs"] = new JArray(recentJobs),
            ["aggregationWindows"] = new JArray(pubWindows),
        };
    }

    private sealed class AdminBucket
    {
        public string Key = "";
        public string Build = "";
        public string Channel = "";
        public string Gpu = "";
        public string GpuCategory = "";
        public string Backend = "";
        public string Browser = "";
        public string BrowserFamily = "";
        public bool HwAccelFailed;
        public readonly HashSet<string> Sessions = new();
        public readonly HashSet<string> Contributors = new();
        public readonly List<double> Boots = new();
        public long Windows;
        public long InvalidOrShortWindows;
        public double Seconds;
        public long Frames;
        public long Presented;
        public long Late;
        public long Repeated;
        public double IntervalSum;
        public double DrawMaxMs;
        public double UpdateMaxMs;
        public double GcPauseMs;
        public long UpdateFrames;
        public long FirstAt = long.MaxValue;
        public long LastAt;
        public readonly long[] DrawHist = new long[TelemetryClassifier.BUCKET_COUNT];
        public readonly long[] UpdateHist = new long[TelemetryClassifier.BUCKET_COUNT];
    }

    private static double? listPercentile(List<double> sorted, double q)
    {
        if (sorted.Count == 0) return null;
        int idx = Math.Clamp((int)Math.Ceiling(sorted.Count * q) - 1, 0, sorted.Count - 1);
        return Math.Round(sorted[idx], 1);
    }

    public JObject GetAdminBuilds(string workload = "gameplay", string? channel = null, int page = 1, int pageSize = 20)
    {
        page = Math.Clamp(page, 1, 500);
        pageSize = Math.Clamp(pageSize, 1, 100);
        string wl = workload is "menu" or "all" ? workload : "gameplay";

        using var c = db.Open();
        var map = new Dictionary<string, AdminBucket>();
        var seenBoots = new HashSet<string>();

        using (var cmd = new NpgsqlCommand("""
            SELECT s.build, COALESCE(s.channel, ''), s.sid, s.contributor_bucket, s.boot_ms, s.hw_accel_failed,
                   w.at, w.play, w.hidden, w.data
            FROM tm_windows w
            JOIN tm_sessions s ON s.sid = w.sid
            WHERE s.build IS NOT NULL AND (@ch::text IS NULL OR s.channel = @ch)
            """, c))
        {
            cmd.Parameters.Add("@ch", NpgsqlTypes.NpgsqlDbType.Text).Value = (object?)channel ?? DBNull.Value;
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                string build = r.GetString(0);
                string ch = r.GetString(1);
                string sid = r.GetString(2);
                string? contrib = r.IsDBNull(3) ? null : r.GetString(3);
                double? bootMs = r.IsDBNull(4) ? null : r.GetDouble(4);
                long at = r.GetInt64(6);
                double? playCol = r.IsDBNull(7) ? null : r.GetDouble(7);
                double? hiddenCol = r.IsDBNull(8) ? null : r.GetDouble(8);
                JObject w;
                try { w = JObject.Parse(r.GetString(9)); }
                catch { continue; }

                var (valid, wkind, _) = TelemetryClassifier.ClassifyWindowForAggregation(w, playCol, hiddenCol);
                if (!valid) continue;
                if (wl != "all" && wkind != wl) continue;

                if (!map.TryGetValue(build, out var b))
                {
                    b = new AdminBucket { Key = build, Build = build, Channel = ch };
                    map[build] = b;
                }
                b.Sessions.Add(sid);
                if (!string.IsNullOrWhiteSpace(contrib)) b.Contributors.Add(contrib);
                if (bootMs is > 0 && seenBoots.Add(build + "|" + sid)) b.Boots.Add(bootMs.Value);
                if (at < b.FirstAt) b.FirstAt = at;
                if (at > b.LastAt) b.LastAt = at;

                var draw = (JObject)w["th"]!["draw"]!;
                var upd = w["th"]?["update"] as JObject;
                b.Windows++;
                b.Seconds += (w["dur"]?.Value<double?>() ?? 0) / 1000.0;
                b.Frames += draw["n"]?.Value<long?>() ?? 0;
                b.Presented += draw["pres"]?.Value<long?>() ?? 0;
                b.Late += draw["late"]?.Value<long?>() ?? 0;
                b.Repeated += draw["empty"]?.Value<long?>() ?? 0;
                b.IntervalSum += draw["is"]?.Value<double?>() ?? 0;
                b.DrawMaxMs = Math.Max(b.DrawMaxMs, draw["im"]?.Value<double?>() ?? 0);
                b.UpdateMaxMs = Math.Max(b.UpdateMaxMs, upd?["wm"]?.Value<double?>() ?? 0);
                b.UpdateFrames += upd?["n"]?.Value<long?>() ?? 0;
                b.GcPauseMs += w["gc"]?["pause"]?.Value<double?>() ?? 0;
                TelemetryClassifier.AddHistogram(b.DrawHist, draw["ih"] as JArray);
                TelemetryClassifier.AddHistogram(b.UpdateHist, upd?["wh"] as JArray);
            }
        }

        // Crash & error counts per build.
        var errorCounts = c.Query("""
            SELECT s.build,
                   COUNT(*) FILTER (WHERE e.kind IN ('crash', 'unclean-exit')),
                   COUNT(*) FILTER (WHERE e.kind = 'spike'),
                   COUNT(*) FILTER (WHERE e.kind = 'log')
            FROM tm_events e JOIN tm_sessions s ON s.sid = e.sid
            WHERE s.build IS NOT NULL
            GROUP BY s.build
            """,
            r => (build: r.GetString(0), crashes: r.GetInt64(1), spikes: r.GetInt64(2), logs: r.GetInt64(3)))
            .ToDictionary(x => x.build, x => (x.crashes, x.spikes, x.logs));

        var ordered = map.Values.OrderByDescending(x => x.LastAt).ToList();
        var items = new List<JObject>();
        for (int i = 0; i < ordered.Count; i++)
        {
            var b = ordered[i];
            var prev = i + 1 < ordered.Count ? ordered[i + 1] : null;
            b.Boots.Sort();
            long hTotal = b.DrawHist.Sum();
            double? meanMs = hTotal > 0 ? Math.Round(b.IntervalSum / hTotal, 3) : null;
            double latePct = b.Frames > 0 ? Math.Round(100.0 * b.Late / b.Frames, 2) : 0;
            var p99 = TelemetryClassifier.HistogramPercentile(b.DrawHist, 0.99);
            var prevP99 = prev != null ? TelemetryClassifier.HistogramPercentile(prev.DrawHist, 0.99) : null;
            double prevLatePct = prev != null && prev.Frames > 0 ? 100.0 * prev.Late / prev.Frames : 0;

            bool regression = false;
            string? regressionNote = null;
            if (prev != null && b.Seconds >= 30 && prev.Seconds >= 30)
            {
                double curP99Lo = p99?.Value<double>("lower") ?? 0;
                double prevP99Lo = prevP99?.Value<double>("lower") ?? 0;
                if (curP99Lo > prevP99Lo * 1.35 && curP99Lo - prevP99Lo >= 4)
                {
                    regression = true;
                    regressionNote = $"P99 increased vs {prev.Build} ({prevP99Lo}ms -> {curP99Lo}ms)";
                }
                else if (latePct > prevLatePct + 3.0 && latePct > 4.0)
                {
                    regression = true;
                    regressionNote = $"Late frames increased vs {prev.Build} ({prevLatePct:F1}% -> {latePct:F1}%)";
                }
            }

            errorCounts.TryGetValue(b.Build, out var errs);
            items.Add(new JObject
            {
                ["build"] = b.Build,
                ["channel"] = b.Channel,
                ["sessions"] = b.Sessions.Count,
                ["distinctContributors"] = b.Contributors.Count,
                ["windows"] = b.Windows,
                ["seconds"] = Math.Round(b.Seconds, 1),
                ["frames"] = b.Frames,
                ["renderSubmissionHz"] = b.Seconds > 0 ? Math.Round(b.Frames / b.Seconds, 1) : 0,
                ["presentedFps"] = b.Seconds > 0 ? Math.Round(b.Presented / b.Seconds, 1) : 0,
                ["engineUpdateHz"] = b.Seconds > 0 ? Math.Round(b.UpdateFrames / b.Seconds, 1) : 0,
                ["meanMs"] = meanMs,
                ["p50"] = TelemetryClassifier.HistogramPercentile(b.DrawHist, 0.50),
                ["p95"] = TelemetryClassifier.HistogramPercentile(b.DrawHist, 0.95),
                ["p99"] = p99,
                ["p999"] = TelemetryClassifier.HistogramPercentile(b.DrawHist, 0.999),
                ["updateWorkP99"] = TelemetryClassifier.HistogramPercentile(b.UpdateHist, 0.99),
                ["drawMaxMs"] = Math.Round(b.DrawMaxMs, 1),
                ["updateMaxMs"] = Math.Round(b.UpdateMaxMs, 1),
                ["latePercent"] = latePct,
                ["gcPauseMsPerMin"] = b.Seconds > 0 ? Math.Round(b.GcPauseMs / (b.Seconds / 60.0), 1) : 0,
                ["bootP50Ms"] = listPercentile(b.Boots, 0.50),
                ["bootP95Ms"] = listPercentile(b.Boots, 0.95),
                ["crashes"] = errs.crashes,
                ["stutterSpikes"] = errs.spikes,
                ["stuttersPerMin"] = b.Seconds > 0 ? Math.Round(errs.spikes / (b.Seconds / 60.0), 2) : 0,
                ["errorLogs"] = errs.logs,
                ["regressionFlag"] = regression,
                ["regressionNote"] = regressionNote,
                ["firstSeen"] = b.FirstAt < long.MaxValue ? DateTimeOffset.FromUnixTimeMilliseconds(b.FirstAt).ToString("O") : null,
                ["lastSeen"] = b.LastAt > 0 ? DateTimeOffset.FromUnixTimeMilliseconds(b.LastAt).ToString("O") : null,
            });
        }

        int total = items.Count;
        var paged = items.Skip((page - 1) * pageSize).Take(pageSize).ToList();
        return new JObject { ["workload"] = wl, ["page"] = page, ["pageSize"] = pageSize, ["total"] = total, ["items"] = new JArray(paged) };
    }

    public JObject GetAdminHardware(string workload = "gameplay", string? buildFilter = null, string? gpuFilter = null, string? browserFilter = null, int page = 1, int pageSize = 25)
    {
        page = Math.Clamp(page, 1, 500);
        pageSize = Math.Clamp(pageSize, 1, 100);
        string wl = workload is "menu" or "all" ? workload : "gameplay";

        using var c = db.Open();
        var map = new Dictionary<string, AdminBucket>();
        var seenBoots = new HashSet<string>();

        using (var cmd = new NpgsqlCommand("""
            SELECT COALESCE(s.build, 'unknown'), COALESCE(s.gpu, 'unknown'), COALESCE(s.browser, 'Other'),
                   COALESCE(s.gpu_category, ''), COALESCE(s.renderer_backend, ''), COALESCE(s.browser_family, ''),
                   s.hw_accel_failed, s.sid, s.contributor_bucket, s.boot_ms, w.at, w.play, w.hidden, w.data
            FROM tm_windows w
            JOIN tm_sessions s ON s.sid = w.sid
            WHERE (@b::text IS NULL OR s.build ILIKE '%' || @b || '%')
              AND (@g::text IS NULL OR s.gpu ILIKE '%' || @g || '%')
              AND (@br::text IS NULL OR s.browser ILIKE '%' || @br || '%' OR s.browser_family ILIKE '%' || @br || '%')
            """, c))
        {
            cmd.Parameters.Add("@b", NpgsqlTypes.NpgsqlDbType.Text).Value = (object?)buildFilter ?? DBNull.Value;
            cmd.Parameters.Add("@g", NpgsqlTypes.NpgsqlDbType.Text).Value = (object?)gpuFilter ?? DBNull.Value;
            cmd.Parameters.Add("@br", NpgsqlTypes.NpgsqlDbType.Text).Value = (object?)browserFilter ?? DBNull.Value;
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                string build = r.GetString(0);
                string gpu = r.GetString(1);
                string rawBr = r.GetString(2);
                var (famNorm, brNorm) = TelemetryClassifier.NormalizeBrowser(rawBr);
                string gpuCat = string.IsNullOrEmpty(r.GetString(3)) ? TelemetryClassifier.ClassifyGpuCategory(gpu) : r.GetString(3);
                string backend = string.IsNullOrEmpty(r.GetString(4)) ? TelemetryClassifier.ClassifyRendererBackend(gpu) : r.GetString(4);
                string brFam = string.IsNullOrEmpty(r.GetString(5)) ? famNorm : r.GetString(5);
                bool hwFailed = r.GetInt16(6) != 0 || TelemetryClassifier.IsSoftwareRenderer(gpu);
                string sid = r.GetString(7);
                string? contrib = r.IsDBNull(8) ? null : r.GetString(8);
                double? bootMs = r.IsDBNull(9) ? null : r.GetDouble(9);
                long at = r.GetInt64(10);
                double? playCol = r.IsDBNull(11) ? null : r.GetDouble(11);
                double? hiddenCol = r.IsDBNull(12) ? null : r.GetDouble(12);

                JObject w;
                try { w = JObject.Parse(r.GetString(13)); }
                catch { continue; }

                var (valid, wkind, _) = TelemetryClassifier.ClassifyWindowForAggregation(w, playCol, hiddenCol);
                string key = $"{build}|{gpu}|{brNorm}";
                if (!map.TryGetValue(key, out var b))
                {
                    b = new AdminBucket
                    {
                        Key = key, Build = build, Gpu = gpu, GpuCategory = gpuCat, Backend = backend,
                        Browser = brNorm, BrowserFamily = brFam, HwAccelFailed = hwFailed,
                    };
                    map[key] = b;
                }
                if (!valid) { b.InvalidOrShortWindows++; continue; }
                if (wl != "all" && wkind != wl) continue;

                b.Sessions.Add(sid);
                if (!string.IsNullOrWhiteSpace(contrib)) b.Contributors.Add(contrib);
                if (bootMs is > 0 && seenBoots.Add(key + "|" + sid)) b.Boots.Add(bootMs.Value);
                if (at < b.FirstAt) b.FirstAt = at;
                if (at > b.LastAt) b.LastAt = at;

                var draw = (JObject)w["th"]!["draw"]!;
                var upd = w["th"]?["update"] as JObject;
                b.Windows++;
                b.Seconds += (w["dur"]?.Value<double?>() ?? 0) / 1000.0;
                b.Frames += draw["n"]?.Value<long?>() ?? 0;
                b.Presented += draw["pres"]?.Value<long?>() ?? 0;
                b.Late += draw["late"]?.Value<long?>() ?? 0;
                b.IntervalSum += draw["is"]?.Value<double?>() ?? 0;
                b.DrawMaxMs = Math.Max(b.DrawMaxMs, draw["im"]?.Value<double?>() ?? 0);
                b.UpdateMaxMs = Math.Max(b.UpdateMaxMs, upd?["wm"]?.Value<double?>() ?? 0);
                b.UpdateFrames += upd?["n"]?.Value<long?>() ?? 0;
                TelemetryClassifier.AddHistogram(b.DrawHist, draw["ih"] as JArray);
                TelemetryClassifier.AddHistogram(b.UpdateHist, upd?["wh"] as JArray);
            }
        }

        var ordered = map.Values.Where(x => x.Windows > 0).OrderByDescending(x => x.LastAt).ToList();
        int total = ordered.Count;
        var paged = ordered.Skip((page - 1) * pageSize).Take(pageSize).Select(b =>
        {
            b.Boots.Sort();
            long hTotal = b.DrawHist.Sum();
            return new JObject
            {
                ["build"] = b.Build,
                ["gpu"] = b.Gpu,
                ["gpuCategory"] = b.GpuCategory,
                ["rendererBackend"] = b.Backend,
                ["hwAccelFailed"] = b.HwAccelFailed,
                ["browser"] = b.Browser,
                ["browserFamily"] = b.BrowserFamily,
                ["sessions"] = b.Sessions.Count,
                ["distinctContributors"] = b.Contributors.Count,
                ["windows"] = b.Windows,
                ["excludedWindows"] = b.InvalidOrShortWindows,
                ["seconds"] = Math.Round(b.Seconds, 1),
                ["frames"] = b.Frames,
                ["renderSubmissionHz"] = b.Seconds > 0 ? Math.Round(b.Frames / b.Seconds, 1) : 0,
                ["presentedFps"] = b.Seconds > 0 ? Math.Round(b.Presented / b.Seconds, 1) : 0,
                ["engineUpdateHz"] = b.Seconds > 0 ? Math.Round(b.UpdateFrames / b.Seconds, 1) : 0,
                ["meanMs"] = hTotal > 0 ? Math.Round(b.IntervalSum / hTotal, 3) : null,
                ["p50"] = TelemetryClassifier.HistogramPercentile(b.DrawHist, 0.50),
                ["p95"] = TelemetryClassifier.HistogramPercentile(b.DrawHist, 0.95),
                ["p99"] = TelemetryClassifier.HistogramPercentile(b.DrawHist, 0.99),
                ["p999"] = TelemetryClassifier.HistogramPercentile(b.DrawHist, 0.999),
                ["updateWorkP99"] = TelemetryClassifier.HistogramPercentile(b.UpdateHist, 0.99),
                ["drawMaxMs"] = Math.Round(b.DrawMaxMs, 1),
                ["latePercent"] = b.Frames > 0 ? Math.Round(100.0 * b.Late / b.Frames, 2) : 0,
                ["bootP50Ms"] = listPercentile(b.Boots, 0.50),
                ["qualityIndicator"] = b.Seconds < 30 ? "short_sample" : b.HwAccelFailed ? "software_renderer" : "ok",
                ["lastSeen"] = b.LastAt > 0 ? DateTimeOffset.FromUnixTimeMilliseconds(b.LastAt).ToString("O") : null,
            };
        }).ToList();

        return new JObject { ["workload"] = wl, ["page"] = page, ["pageSize"] = pageSize, ["total"] = total, ["items"] = new JArray(paged) };
    }

    public JObject GetAdminCohorts(string? windowId = null, int page = 1, int pageSize = 50)
    {
        page = Math.Clamp(page, 1, 500);
        pageSize = Math.Clamp(pageSize, 1, 200);
        using var c = db.Open();
        int offset = (page - 1) * pageSize;

        long total = c.Scalar<long>("SELECT COUNT(*) FROM tm_public_cohorts WHERE (@w::text IS NULL OR window_id = @w)", ("@w", windowId));
        var rows = c.Query("""
            SELECT pc.window_id, pw.status, pw.publish_after, pc.workload, pc.dimension, pc.category,
                   pc.qualifying_sessions, pc.distinct_contributors, pc.qualifying_windows, pc.qualifying_seconds,
                   pc.frame_count, pc.presented_frames, pc.late_frames, pc.draw_interval_sum,
                   pc.draw_hist, pc.update_hist, pc.suppressed, pc.suppression_reason
            FROM tm_public_cohorts pc
            JOIN tm_public_windows pw ON pw.window_id = pc.window_id
            WHERE (@w::text IS NULL OR pc.window_id = @w)
            ORDER BY pw.window_end DESC, pc.workload, pc.dimension, pc.suppressed, pc.qualifying_sessions DESC
            LIMIT @l OFFSET @o
            """,
            r =>
            {
                var dh = JsonConvert.DeserializeObject<long[]>(r.GetString(14)) ?? new long[TelemetryClassifier.BUCKET_COUNT];
                var uh = JsonConvert.DeserializeObject<long[]>(r.GetString(15)) ?? new long[TelemetryClassifier.BUCKET_COUNT];
                long hTotal = dh.Sum();
                long frames = r.GetInt64(10);
                long late = r.GetInt64(12);
                return new JObject
                {
                    ["windowId"] = r.GetString(0),
                    ["windowStatus"] = r.GetString(1),
                    ["publishAfter"] = DateTimeOffset.FromUnixTimeMilliseconds(r.GetInt64(2)).ToString("O"),
                    ["workload"] = r.GetString(3),
                    ["dimension"] = r.GetString(4),
                    ["category"] = r.GetString(5),
                    ["qualifyingSessions"] = r.GetInt64(6),
                    ["distinctContributors"] = r.GetInt64(7),
                    ["qualifyingWindows"] = r.GetInt64(8),
                    ["qualifyingSeconds"] = Math.Round(r.GetDouble(9), 1),
                    ["meanMs"] = hTotal > 0 ? Math.Round(r.GetDouble(13) / hTotal, 3) : null,
                    ["p50"] = TelemetryClassifier.HistogramPercentile(dh, 0.50),
                    ["p95"] = TelemetryClassifier.HistogramPercentile(dh, 0.95),
                    ["p99"] = TelemetryClassifier.HistogramPercentile(dh, 0.99),
                    ["p999"] = TelemetryClassifier.HistogramPercentile(dh, 0.999),
                    ["updateWorkP99"] = TelemetryClassifier.HistogramPercentile(uh, 0.99),
                    ["latePercent"] = frames > 0 ? Math.Round(100.0 * late / frames, 2) : 0,
                    ["suppressed"] = r.GetInt32(16) != 0,
                    ["suppressionReason"] = r.IsDBNull(17) ? null : r.GetString(17),
                };
            }, ("@w", windowId), ("@l", pageSize), ("@o", offset));

        return new JObject { ["page"] = page, ["pageSize"] = pageSize, ["total"] = total, ["items"] = new JArray(rows) };
    }

    public JObject GetAdminErrors(string? buildFilter = null, string? kindFilter = null, int page = 1, int pageSize = 30)
    {
        page = Math.Clamp(page, 1, 500);
        pageSize = Math.Clamp(pageSize, 1, 100);
        int offset = (page - 1) * pageSize;
        using var c = db.Open();

        long total = c.Scalar<long>("""
            SELECT COUNT(*) FROM tm_events e
            JOIN tm_sessions s ON s.sid = e.sid
            WHERE e.kind IN ('crash', 'unclean-exit', 'log', 'context-lost', 'boot-stall', 'spike')
              AND (@b::text IS NULL OR s.build ILIKE '%' || @b || '%')
              AND (@k::text IS NULL OR e.kind = @k)
            """, ("@b", buildFilter), ("@k", kindFilter));

        var rows = c.Query("""
            SELECT e.id, e.at, e.kind, e.name, e.ms, e.scr, e.ov, s.build, s.gpu, s.browser, s.hw_accel_failed, e.data
            FROM tm_events e
            JOIN tm_sessions s ON s.sid = e.sid
            WHERE e.kind IN ('crash', 'unclean-exit', 'log', 'context-lost', 'boot-stall', 'spike')
              AND (@b::text IS NULL OR s.build ILIKE '%' || @b || '%')
              AND (@k::text IS NULL OR e.kind = @k)
            ORDER BY e.at DESC
            LIMIT @l OFFSET @o
            """,
            r =>
            {
                string? preview = null;
                if (!r.IsDBNull(11))
                {
                    try
                    {
                        var d = JObject.Parse(r.GetString(11));
                        preview = d["text"]?.Value<string>() ?? d["fatal"]?.Value<string>() ?? d["kd"]?.Value<string>();
                        if (preview != null && preview.Length > 280) preview = preview[..280] + "…";
                    }
                    catch { }
                }
                return new JObject
                {
                    ["id"] = r.GetInt64(0),
                    ["at"] = DateTimeOffset.FromUnixTimeMilliseconds(r.GetInt64(1)).ToString("O"),
                    ["kind"] = r.GetString(2),
                    ["name"] = r.IsDBNull(3) ? null : r.GetString(3),
                    ["ms"] = r.IsDBNull(4) ? null : Math.Round(r.GetDouble(4), 1),
                    ["screen"] = r.IsDBNull(5) ? null : r.GetString(5),
                    ["overlay"] = r.IsDBNull(6) ? null : r.GetString(6),
                    ["build"] = r.IsDBNull(7) ? null : r.GetString(7),
                    ["gpu"] = r.IsDBNull(8) ? null : r.GetString(8),
                    ["browser"] = r.IsDBNull(9) ? null : TelemetryClassifier.NormalizeBrowser(r.GetString(9)).normalized,
                    ["hwAccelFailed"] = r.GetInt32(10) != 0,
                    ["summary"] = preview,
                };
            }, ("@b", buildFilter), ("@k", kindFilter), ("@l", pageSize), ("@o", offset));

        var byKind = c.Query("""
            SELECT kind, COUNT(*) FROM tm_events
            WHERE kind IN ('crash', 'unclean-exit', 'log', 'context-lost', 'boot-stall', 'spike')
            GROUP BY kind ORDER BY 2 DESC
            """, r => new JObject { ["kind"] = r.GetString(0), ["count"] = r.GetInt64(1) });

        return new JObject
        {
            ["page"] = page, ["pageSize"] = pageSize, ["total"] = total,
            ["countsByKind"] = new JArray(byKind),
            ["items"] = new JArray(rows),
        };
    }

    public void Dispose() => aggregateTimer.Dispose();
}
