/// SYS-PERF-007: freshness window for tab-activation refetches. Tapping
/// between tabs within this window reuses the already-loaded data instead of
/// firing another page-1 request (the IndexedStack keeps the screen alive, so
/// the content is still on screen). Explicit pull-to-refresh and mutations
/// bypass this and always refetch.
const Duration tabRefreshWindow = Duration(seconds: 45);
