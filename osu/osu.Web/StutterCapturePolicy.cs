namespace osu.Web
{
    /// <summary>Display stalls only: CPU work duration alone does not imply a missed presentation.</summary>
    public static class StutterCapturePolicy
    {
        public static bool ShouldCapture(double interval, double period, int repeated, int endedRun, double maxUpdateHz = 0)
        {
            if (interval <= 0 || interval > 1000)
                return false;

            if (interval > period * 1.6 + 1)
                return true;

            // When display refresh exceeds the update cap (e.g. 360 Hz panel vs 240 Hz cap), beat-frequency
            // empty runs of 2 frames are expected and must not consume the 60 s flight capture budget.
            bool beatExpected = maxUpdateHz > 0 && period < (1000.0 / maxUpdateHz) * 0.98;
            if (beatExpected)
                return repeated * period >= 33 || endedRun * period >= 33;

            return repeated == 2 || endedRun >= 2;
        }

        // A major stall may bypass the ten-second sampling cooldown; an active recording already
        // includes subsequent stalls, so it is never replaced or truncated by another trigger.
        public static bool IsSevere(double interval, double period, int repeated, int endedRun)
            => interval >= 100 || repeated * period >= 100 || endedRun * period >= 100;
    }
}
