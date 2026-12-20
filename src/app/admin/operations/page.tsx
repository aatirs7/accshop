import { redirect } from "next/navigation";

/**
 * Operations merged into the Overview: its queues (payments to confirm,
 * paid not delivered, claims, tickets, commissions, applications) are in
 * "Needs you" there, alongside the wholesale and stock work it never showed.
 * Old links and bookmarks land on the Overview.
 */
export default function OperationsPage(): never {
  redirect("/admin");
}
