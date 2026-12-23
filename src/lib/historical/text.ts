/** "2026-12-21" as "Dec 21, 2026", with no time zone in between. */
export const fmtDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
