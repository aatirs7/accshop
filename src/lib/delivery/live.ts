import { db } from "@/lib/db";
import type { DeliveryDeps } from "./distributions";
import { discordNoticeSender } from "./notice";
import { liveReader } from "./reader";

/** The real Discord, for pages, actions and routes. The sender still refuses while its switch is off. */
export const liveDelivery = (): DeliveryDeps => ({ reader: liveReader, sender: discordNoticeSender(db) });
