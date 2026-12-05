// xc-osu! server: configurable telemetry privacy thresholds, retention and ingestion bounds. xc softworks (kudasaixc)

namespace XcOsu.Server.Services;

public sealed class TelemetryOptions
{
    /// <summary>Retention for raw optional performance telemetry and diagnostic reports (days).</summary>
    public int RetentionDays { get; set; } = 30;

    /// <summary>Retention for sufficiently anonymized aggregate cohort records (days).</summary>
    public int AggregateRetentionDays { get; set; } = 365;

    /// <summary>Minimum distinct privacy-preserving contributors required before publishing a public cohort.</summary>
    public int MinContributors { get; set; } = 10;

    /// <summary>Minimum qualifying sessions required before publishing a public cohort.</summary>
    public int MinSessions { get; set; } = 30;

    /// <summary>Minimum hours after a fixed aggregation window closes before public publication.</summary>
    public int PublicationDelayHours { get; set; } = 24;

    /// <summary>Minimum valid active-gameplay observation seconds for a session to qualify for gameplay cohorts.</summary>
    public int MinQualifyingGameplaySeconds { get; set; } = 30;

    /// <summary>Minimum valid menu observation seconds for a session to qualify for menu cohorts.</summary>
    public int MinQualifyingMenuSeconds { get; set; } = 30;

    /// <summary>Maximum accepted telemetry batches per session per minute (flood protection).</summary>
    public int MaxBatchesPerSessionPerMinute { get; set; } = 35;

    public long MaxSessionBytes { get; set; } = 40L * 1024 * 1024;
    public long MaxDailyBytes { get; set; } = 400L * 1024 * 1024;
    public long MaxDbBytes { get; set; } = 3L * 1024 * 1024 * 1024;

    public static TelemetryOptions Load(IConfiguration config)
    {
        var opts = new TelemetryOptions();
        config.GetSection("Telemetry").Bind(opts);
        // Clamp to safe floors so a typo in configuration cannot silently disable privacy protections.
        opts.RetentionDays = Math.Clamp(opts.RetentionDays, 1, 365);
        opts.AggregateRetentionDays = Math.Clamp(opts.AggregateRetentionDays, 30, 3650);
        opts.MinContributors = Math.Max(opts.MinContributors, 5);
        opts.MinSessions = Math.Max(opts.MinSessions, 10);
        opts.PublicationDelayHours = Math.Max(opts.PublicationDelayHours, 1);
        opts.MinQualifyingGameplaySeconds = Math.Max(opts.MinQualifyingGameplaySeconds, 10);
        opts.MinQualifyingMenuSeconds = Math.Max(opts.MinQualifyingMenuSeconds, 10);
        opts.MaxBatchesPerSessionPerMinute = Math.Clamp(opts.MaxBatchesPerSessionPerMinute, 5, 120);
        return opts;
    }
}
