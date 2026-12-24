import { env } from "@/lib/env";

/** The page a buyer can open without signing in. It shows the order's progress and nothing personal. */
export const statusLink = (orderCode: string) => `${env.APP_URL}/checkout/success?oc=${orderCode}`;
