import NextAuth from "next-auth";
import ResendProvider from "next-auth/providers/resend";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import { and, count, eq, gt } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  accounts,
  sessions,
  users,
  verificationTokens,
} from "@/lib/db/schema";
import { adminEmails, env } from "@/lib/env";
import { sendEmail } from "@/lib/email/resend";
import { MagicLinkEmail } from "@/lib/email/templates";

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: DrizzleAdapter(db, {
    usersTable: users,
    accountsTable: accounts,
    sessionsTable: sessions,
    verificationTokensTable: verificationTokens,
  }),
  // Database sessions: revocable server-side, which matters when a session
  // gates one-time credential reveals.
  session: { strategy: "database" },
  secret: env.AUTH_SECRET,
  trustHost: true,
  pages: {
    signIn: "/login",
    verifyRequest: "/login/check-email",
  },
  providers: [
    ResendProvider({
      from: env.EMAIL_FROM,
      maxAge: 24 * 60 * 60,
      async sendVerificationRequest({ identifier, url }) {
        // Links last a day, so one that ends in more than 23 hours was asked for within the last hour.
        const [recent] = await db
          .select({ n: count() })
          .from(verificationTokens)
          .where(and(eq(verificationTokens.identifier, identifier), gt(verificationTokens.expires, new Date(Date.now() + 23 * 3_600_000))));
        // The page says the same thing either way.
        if (Number(recent?.n) > 5) return;
        await sendEmail({
          kind: "sign_in",
          to: identifier,
          subject: "Sign in to ACCSHOPP",
          react: MagicLinkEmail({ url }),
          text: `Sign in to ACCSHOPP: ${url}\n\nThis link expires in 24 hours.`,
        });
      },
    }),
  ],
  callbacks: {
    session({ session, user }) {
      session.user.id = user.id;
      session.user.role = user.role;
      return session;
    },
  },
  events: {
    async signIn({ user }) {
      // ADMIN_EMAILS bootstrap: promote on every sign-in so the owner can
      // never be locked out of the admin panel by a bad DB edit.
      if (
        user.id &&
        user.email &&
        adminEmails.includes(user.email.toLowerCase()) &&
        user.role !== "admin"
      ) {
        await db
          .update(users)
          .set({ role: "admin" })
          .where(eq(users.id, user.id));
      }
    },
  },
});
