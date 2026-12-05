// xc-osu! server: public status/benchmark/community-performance API (Layer A) + private admin telemetry API (Layer C). xc softworks (kudasaixc)

using Newtonsoft.Json.Linq;
using XcOsu.Server.Data;
using XcOsu.Server.Services;

namespace XcOsu.Server.Api;

public static class StatusTelemetry
{
    private static readonly HashSet<string> allowedCommunityParams = new(StringComparer.OrdinalIgnoreCase)
    {
        "workload", "dimension",
    };

    private static readonly string benchmarkFile = Path.Combine(AppContext.BaseDirectory, "Content", "official-benchmarks.json");

    public static void Map(WebApplication app)
    {
        // ---------------------------------------------------------------- Layer A: Public Status APIs (strict DTO allowlists)

        app.MapGet("/api/xc/status/benchmarks", async Task<IResult> (HttpContext ctx) =>
        {
            ctx.Response.Headers.CacheControl = "public, max-age=300";
            return await ResponseCache.GetOrBuild("status:benchmarks:v1", TimeSpan.FromMinutes(5), () =>
            {
                if (!File.Exists(benchmarkFile))
                    return Json.Ok(new { schemaVersion = 1, source = "official_developer_benchmark", benchmarks = Array.Empty<object>() });
                try
                {
                    var doc = JObject.Parse(File.ReadAllText(benchmarkFile));
                    return Json.Ok(doc);
                }
                catch
                {
                    return Json.Ok(new { schemaVersion = 1, source = "official_developer_benchmark", benchmarks = Array.Empty<object>() });
                }
            });
        });

        app.MapGet("/api/xc/status/community-performance", async Task<IResult> (HttpContext ctx, TelemetryAggregation agg) =>
        {
            // Anti-enumeration & anti-differencing: reject any unexpected filter/debug query parameter.
            foreach (string key in ctx.Request.Query.Keys)
            {
                if (!allowedCommunityParams.Contains(key))
                    return Json.Error("Unsupported filter parameter.", 400);
            }

            string? workload = ctx.Request.Query["workload"].ToString();
            if (string.IsNullOrEmpty(workload)) workload = null;
            else if (workload is not ("gameplay" or "menu"))
                return Json.Error("Invalid workload filter (allowed: gameplay, menu).", 400);

            string? dimension = ctx.Request.Query["dimension"].ToString();
            if (string.IsNullOrEmpty(dimension)) dimension = null;
            else if (dimension is not ("hardware" or "resolution" or "refresh"))
                return Json.Error("Invalid dimension filter (allowed: hardware, resolution, refresh).", 400);

            ctx.Response.Headers.CacheControl = "public, max-age=300";
            string cacheKey = $"status:community:v2:{workload ?? "all"}:{dimension ?? "all"}";
            return await ResponseCache.GetOrBuild(cacheKey, TimeSpan.FromMinutes(5), () =>
                Json.Ok(agg.GetPublicCommunityPerformance(workload, dimension)));
        });

        app.MapPost("/api/xc/clear-engine-cache", (HttpContext ctx) =>
        {
            if (!BrowserSession.SameOrigin(ctx.Request)) return Results.StatusCode(403);
            ctx.Response.Headers.CacheControl = "no-store";
            ctx.Response.Headers["Clear-Site-Data"] = "\"cache\"";
            return Results.NoContent();
        });

        // ---------------------------------------------------------------- Layer C: Private Administrative Telemetry APIs

        var admin = app.MapGroup("/api/xc/admin/telemetry").AddEndpointFilter(async (efiCtx, next) =>
        {
            efiCtx.HttpContext.Response.Headers.CacheControl = "no-store";
            efiCtx.HttpContext.Response.Headers.Pragma = "no-cache";
            return await next(efiCtx);
        });

        admin.MapGet("/overview", (HttpContext ctx, Db db, TelemetryAggregation agg, AuditLog audit) =>
        {
            if (Admin.Staff(ctx, db) is not int staffId) return Admin.Denied(ctx, db);
            audit.Write("telemetry.admin_overview", staffId, "telemetry", null, ctx);
            return Json.Ok(agg.GetAdminOverview());
        });

        admin.MapGet("/builds", (HttpContext ctx, Db db, TelemetryAggregation agg, string? workload, string? channel, int? page, int? pageSize) =>
        {
            if (Admin.Staff(ctx, db) is null) return Admin.Denied(ctx, db);
            string? cleanChannel = string.IsNullOrWhiteSpace(channel) ? null : channel.Trim();
            return Json.Ok(agg.GetAdminBuilds(workload ?? "gameplay", cleanChannel, page ?? 1, pageSize ?? 20));
        });

        admin.MapGet("/hardware", (HttpContext ctx, Db db, TelemetryAggregation agg, string? workload, string? build, string? gpu, string? browser, int? page, int? pageSize) =>
        {
            if (Admin.Staff(ctx, db) is null) return Admin.Denied(ctx, db);
            static string? clean(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim()[..Math.Min(s.Trim().Length, 120)];
            return Json.Ok(agg.GetAdminHardware(workload ?? "gameplay", clean(build), clean(gpu), clean(browser), page ?? 1, pageSize ?? 25));
        });

        admin.MapGet("/cohorts", (HttpContext ctx, Db db, TelemetryAggregation agg, string? window, int? page, int? pageSize) =>
        {
            if (Admin.Staff(ctx, db) is null) return Admin.Denied(ctx, db);
            string? cleanWin = string.IsNullOrWhiteSpace(window) ? null : window.Trim();
            return Json.Ok(agg.GetAdminCohorts(cleanWin, page ?? 1, pageSize ?? 50));
        });

        admin.MapGet("/errors", (HttpContext ctx, Db db, TelemetryAggregation agg, string? build, string? kind, int? page, int? pageSize) =>
        {
            if (Admin.Staff(ctx, db) is null) return Admin.Denied(ctx, db);
            static string? clean(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim()[..Math.Min(s.Trim().Length, 80)];
            return Json.Ok(agg.GetAdminErrors(clean(build), clean(kind), page ?? 1, pageSize ?? 30));
        });

        admin.MapPost("/aggregate", (HttpContext ctx, Db db, TelemetryAggregation agg, AuditLog audit) =>
        {
            if (Admin.Staff(ctx, db) is not int staffId) return Admin.Denied(ctx, db);
            var res = agg.RunAggregation();
            audit.Write("telemetry.admin_aggregate", staffId, "telemetry", null, ctx,
                new JObject { ["windows"] = res.WindowsProcessed, ["published"] = res.PublishedCohorts, ["suppressed"] = res.SuppressedCohorts });
            return Json.Ok(new { windowsProcessed = res.WindowsProcessed, publishedCohorts = res.PublishedCohorts, suppressedCohorts = res.SuppressedCohorts });
        });

        admin.MapPost("/purge", (HttpContext ctx, Db db, Telemetry telemetry, AuditLog audit) =>
        {
            if (Admin.Staff(ctx, db) is not int staffId) return Admin.Denied(ctx, db);
            var res = telemetry.PurgeNow();
            audit.Write("telemetry.admin_purge", staffId, "telemetry", null, ctx,
                new JObject { ["rawDeleted"] = res.RawRowsDeleted, ["aggregatesDeleted"] = res.AggregateWindowsDeleted, ["saltsDeleted"] = res.ExpiredSaltsDeleted });
            return Json.Ok(new { rawRowsDeleted = res.RawRowsDeleted, aggregateWindowsDeleted = res.AggregateWindowsDeleted, expiredSaltsDeleted = res.ExpiredSaltsDeleted });
        });
    }
}
