import { planArchive } from "./plan";
import { readTab } from "./sheet";

/** Invented lines for the owner's preview, in the shape of a cleaned sheet, with no names in it. No real person or delivery. */
const LINES = [
  "9/8,🟢 Delivered,9/22,,",
  "9/19,🟢 Delivered,10/3,,",
  "10/2,🟢 Delivered,10/16,,",
  "10/14,Replaced,10/28,,",
  "10/30,🟢 Delivered,11/13,,",
  "11/6,Refunded,,,",
  "11/21,🟢 Delivered,12/5,,",
  "11/28,Returned,12/12,,",
  "12/3,🟢 Delivered,ask coach,,",
  "12/9,Given out,12/23,,",
  "12/15,Pending,,,",
  "12/20,🟢 Delivered,1/3,,",
  "12/22,🟢 Delivered,1/5,,",
  "12/22,🟢 Delivered,12/5,,",
];

/** Read by the same code as a real import, and never saved. */
export function sampleArchive() {
  const tab = readTab("Example tab", ["Date Delivered,Status,Warranty ends,Client,Delivered By", ...LINES].join("\n"));
  const { rows } = planArchive([{ tab: "Example tab", rows: tab.rows }], "2026-12-31");
  return rows.reverse().map((r) => ({ ...r, id: `example-${r.row}`, partnerId: "example", partnerName: "Example Partner" }));
}
