import { env } from "@/lib/env";
import { portalOn } from "@/lib/portal/config";

/** Two switches, read on the server at the moment they matter. Each is off unless set to exactly "on". */

/** Bringing a sheet into the archive. Off: no import button, and every import action refuses. Undo keeps working. */
export const archiveImportOn = () => env.HISTORICAL_IMPORT === "on";

/** The archive inside the partner portal. It also needs the portal itself. */
export const archiveInPortalOn = () => portalOn() && env.HISTORICAL_ARCHIVE_PORTAL === "on";
