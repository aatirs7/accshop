import { sql } from "drizzle-orm";
import { bulkSales } from "@/lib/db/schema";

/**
 * Bulk orders that count toward revenue, profit and sales: every bulk order
 * typed in by hand (no payment status, exactly as before), and payment link
 * orders only once they are paid. Unpaid, expired, cancelled and
 * payment-review orders are left out of every total.
 */
export const countedBulkSale = sql`(${bulkSales.paymentStatus} is null or ${bulkSales.paymentStatus} = 'paid')`;
