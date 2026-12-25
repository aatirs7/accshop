import { createElement } from "react";
import { env } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { AccessCodeEmail, AccountsReadyEmail } from "@/lib/email/templates";
import { LINK_DAYS, guideUrl, linkToken, linkUrl } from "./config";

/** What a delivery email says. Kept with the link so a retry is the same email. Never a sign-in detail. */
export type DeliveryMail = {
  orderCode: string;
  product: string;
  /** Accounts in this delivery, and on the whole order. */
  count: number;
  total: number;
  reissue: boolean;
  /** One line per account when their dates differ, otherwise a single one. */
  warranty: string[];
};

export type MailUnit = { position: number; startsAt: Date | null; endsAt: Date | null; fromOriginal: boolean };

export function warrantyLines(units: MailUnit[]): string[] {
  const say = (u: MailUnit) => {
    if (!u.endsAt || !u.startsAt) return "14 days from handover";
    return `${formatDate(u.startsAt)} to ${formatDate(u.endsAt)}${u.fromOriginal ? ", kept from the original account" : ""}`;
  };
  const lines = units.map(say);
  return new Set(lines).size <= 1 ? lines.slice(0, 1) : units.map((u, i) => `Account ${u.position}: ${lines[i]}`);
}

export const accountsWord = (n: number) => (n === 1 ? "account" : "accounts");

/** "2 of the 5 accounts on this order", or just the number when it is all of them. */
export const unitsText = (m: Pick<DeliveryMail, "count" | "total">) => (m.count === m.total ? `${m.count} ${accountsWord(m.count)}` : `${m.count} of the ${m.total} accounts on this order`);

export function deliveryEmail(mail: DeliveryMail, linkId: string) {
  const url = linkUrl(linkToken(linkId));
  const one = mail.count === 1;
  const them = one ? "it" : "them";
  const lead = mail.reissue
    ? `Here is your new private link for order ${mail.orderCode}. Earlier links no longer work.`
    : `Open ${them} on your private page. For your safety, the sign-in details are there and never in an email.`;
  return {
    subject: mail.reissue ? `Your new private link, order ${mail.orderCode}` : `Your ACCSHOPP ${one ? "account is" : "accounts are"} ready, order ${mail.orderCode}`,
    react: createElement(AccountsReadyEmail, { ...mail, lead, units: unitsText(mail), url, guideUrl: guideUrl(), supportEmail: env.SUPPORT_EMAIL, linkDays: LINK_DAYS }),
    text: [
      lead,
      `Order: ${mail.orderCode}\nProduct: ${mail.product}\nIn this delivery: ${unitsText(mail)}`,
      `Open your ${accountsWord(mail.count)}: ${url}`,
      `We email you a 6 digit code when you open it, so only you can see the details. The link works for ${LINK_DAYS} days.`,
      `Warranty (14 days, replacement):\n${mail.warranty.join("\n")}`,
      `Before you sign in, read the warm-up guide: ${guideUrl()}`,
      `Questions? Reply to this email or write to ${env.SUPPORT_EMAIL}. We never ask for your password or code.`,
    ].join("\n\n"),
  };
}

export const codeEmail = (code: string) => ({
  subject: "Your ACCSHOPP code",
  react: createElement(AccessCodeEmail, { code }),
  text: `Your code is ${code}.\n\nEnter it on the page you just opened to see your account details. It works once, for 10 minutes. We never ask for this code in a message or a call.\n\nIf you did not open that page, you can ignore this email.`,
});
