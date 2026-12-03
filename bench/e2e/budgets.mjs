// Acceptance budgets for the end-to-end campaign. Fixed on 2026-12-03, before the campaign and
// before any product change made in response to it, from two calibration runs of the production
// build at commit d9da653 (startup 2.2-2.4 s over six launches; quiet idle 1.45-1.48% of one core,
// which already misses the first budget) and from the verified numbers of BENCHMARK_REPORT.md
// (idle CPU target below 1%; soak growth within 5%). They are not to be changed afterwards.
//
// Latencies are what the harness can observe end to end, so they include its own polling
// (25 ms for page conditions, 250-300 ms where the outcome is confirmed on the server).
export const BUDGETS = {
    idleCpuPct: 1.0, // mean quiet idle, whole process tree, percent of one logical core; foreground and minimised
    soakGrowthPct: 5, // PSS at the last idle checkpoint against the first, same windows open, queue drained
    startMedianMs: 3000, // signed-in launch to main page shown and first sync done (calibration median 2.3 s + 30%)
    openFirstP95Ms: 1500, // click to the list window and its Mattermost view existing, first time in a session
    openAgainP95Ms: 400, // click to an already open window being raised
    switchP95Ms: 2500, // click on a list entry to that conversation's composer being present
    linkP95Ms: 4000, // click on a dashboard link to the exact message being in view
    sendP95Ms: 3000, // typed message to its presence on the server, seen from the recipient's account
    dashboardP95Ms: 3000, // message posted by another account to the DM list reordering
};
