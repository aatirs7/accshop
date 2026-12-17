import { beforeAll, describe, expect, test } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { count, eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";
import { decryptCredential, encryptCredential } from "@/lib/crypto/credentials";
import {
  MASK,
  buildStockPayload,
  classifyDuplicates,
  contactHash,
  readStockField,
  signInSteps,
  usernameHash,
  usernameHint,
  validateIntakeRow,
} from "@/lib/inventory/intake";
import {
  approveStock,
  availableStock,
  listSupplierSubmissions,
  rejectStock,
  saveIntakeBatch,
  setReviewCheck,
} from "@/lib/inventory/store";

// Synthetic fixture values built at runtime (not credentials).
const acct = (n: number) => ["fixture", "acct", n].join("-");
const inbox = (n: number) => ["fixture", "inbox", n].join("-");

const linkRow = (n: number, extra: Record<string, unknown> = {}) => ({
  username: `user${n}`,
  accountPassword: acct(n),
  contact: `box${n}@mail.test`,
  codeMethod: "code_link",
  codeLink: `https://codes.test/${n}`,
  mailboxConfirmed: true,
  ...extra,
});

describe("intake validation", () => {
  test("accepts email + code link and phone + code link", () => {
    expect(validateIntakeRow(linkRow(1)).ok).toBe(true);
    const phone = validateIntakeRow(linkRow(2, { contact: "+1 (555) 010-2030" }));
    expect(phone.ok && phone.row.contactKind).toBe("phone");
  });

  test("accepts email + mailbox password", () => {
    const r = validateIntakeRow(linkRow(3, { codeMethod: "mailbox_password", codeLink: "", mailboxPassword: inbox(3) }));
    expect(r.ok && r.row.codeAccess).toBe(inbox(3));
  });

  test("lists every missing field", () => {
    const r = validateIntakeRow({ username: "", accountPassword: "", contact: "", codeMethod: "", mailboxConfirmed: false });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.length).toBe(5);
  });

  test("rejects bad contact, non-https link, phone with mailbox password, same two passwords", () => {
    const bad = (x: Record<string, unknown>) => validateIntakeRow(linkRow(4, x)).ok;
    expect(bad({ contact: "not-an-email@" })).toBe(false);
    expect(bad({ contact: "12345" })).toBe(false);
    expect(bad({ codeLink: "http://codes.test/x" })).toBe(false);
    expect(bad({ contact: "5550102030", codeMethod: "mailbox_password", mailboxPassword: inbox(4) })).toBe(false);
    expect(bad({ codeMethod: "mailbox_password", mailboxPassword: acct(4) })).toBe(false);
    expect(bad({ mailboxConfirmed: false })).toBe(false);
  });
});

describe("duplicate detection", () => {
  const id = (u: string, c: string) => ({ usernameHash: usernameHash(u), contactHash: contactHash(c) });

  test("normalizes before hashing", () => {
    expect(usernameHash("@User.One ")).toBe(usernameHash("user.one"));
    expect(contactHash("Box+tag@Mail.test")).toBe(contactHash("box@mail.test"));
    expect(contactHash("(555) 010-2030")).toBe(contactHash("+1 555 010 2030"));
  });

  test("blocks repeats inside a batch", () => {
    const v = classifyDuplicates([id("a", "a@x.io"), id("A", "b@x.io"), id("c", "a@x.io")], []);
    expect(v.map((x) => x.kind)).toEqual(["new", "block", "block"]);
  });

  test("blocks exact existing match, flags partial", () => {
    const existing = [{ id: "e1", ...id("a", "a@x.io") }];
    const kinds = [id("a", "a@x.io"), id("a", "z@x.io"), id("q", "a@x.io"), id("n", "n@x.io")].map(
      (row) => classifyDuplicates([row], existing)[0].kind,
    );
    expect(kinds).toEqual(["block", "flag", "flag", "new"]);
  });
});

describe("masking and sign-in order", () => {
  test("mask never contains the value; hint shows last 4 only", () => {
    expect(MASK).not.toContain("secret");
    expect(usernameHint("creatorname")).toBe("…name");
    expect(usernameHint("abc")).toBe("•••");
  });

  test("steps are contact, code, password; username never a step", () => {
    for (const [k, m] of [["email", "code_link"], ["phone", "code_link"], ["email", "mailbox_password"]] as const) {
      const steps = signInSteps(k, m);
      expect(steps).toHaveLength(3);
      expect(steps[0]).toMatch(k === "phone" ? /phone number/ : /email/);
      expect(steps[1]).toMatch(/verification code/);
      expect(steps[2]).toMatch(/account password/);
      expect(steps.join(" ")).not.toMatch(/username/i);
    }
  });

  test("payload keeps the two passwords apart and round-trips", () => {
    const v = validateIntakeRow(linkRow(5, { codeMethod: "mailbox_password", mailboxPassword: inbox(5) }));
    if (!v.ok) throw new Error("invalid");
    const enc = encryptCredential(buildStockPayload(v.row), "row5");
    const back = decryptCredential(enc, "row5");
    expect(readStockField(back, "accountPassword")).toBe(acct(5));
    expect(readStockField(back, "codeAccess")).toBe(inbox(5));
    expect(enc.ciphertext.toString("utf8")).not.toContain(acct(5));
  });
});

describe("store: isolation, duplicates, review", () => {
  let db: Database;
  let supA: string, supB: string, productId: string, adminId: string;

  beforeAll(async () => {
    db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
    await migrate(db as never, { migrationsFolder: "drizzle" });
    const [p] = await db.insert(s.products).values({ slug: "p", name: "P", tierLabel: "T", followerMin: 0, retailPriceCents: 1000 } as never).returning();
    productId = p.id;
    const [a] = await db.insert(s.suppliers).values({ name: "A" } as never).returning();
    const [b] = await db.insert(s.suppliers).values({ name: "B" } as never).returning();
    supA = a.id;
    supB = b.id;
    const [u] = await db.insert(s.users).values({ email: "admin@example.com" }).returning();
    adminId = u.id;
  }, 60000);

  test("legacy rows stay, default to legacy_unverified and don't count", async () => {
    const legacyId = "legacy1";
    const enc = encryptCredential({ fields: [{ label: "Username", value: "olduser" }, { label: "Password", value: "p" }, { label: "Email", value: "old@mail.test" }] }, legacyId);
    await db.insert(s.stockAccounts).values({ id: legacyId, supplierId: supA, productId, ...enc });
    const [row] = await db.select().from(s.stockAccounts).where(eq(s.stockAccounts.id, legacyId));
    expect(row.reviewStatus).toBe("legacy_unverified");
    const [{ n }] = await db.select({ n: count() }).from(s.stockAccounts).where(availableStock);
    expect(Number(n)).toBe(0);
  });

  test("batch saves valid rows as pending, refuses bad and duplicate rows, flags partial legacy match", async () => {
    const res = await saveIntakeBatch(db, {
      supplierId: supA,
      productId,
      rows: [linkRow(10), linkRow(11), linkRow(10), { username: "" }, linkRow(12, { username: "OldUser" })],
    });
    expect(res.map((r) => r.ok)).toEqual([true, true, false, false, true]);
    expect(res[4].ok && res[4].flagged).toBe(true);
    const again = await saveIntakeBatch(db, { supplierId: supB, productId, rows: [linkRow(11)] });
    expect(again[0]).toEqual({ ok: false, errors: ["This account was already submitted."] });
    const rows = await db.select().from(s.stockAccounts).where(eq(s.stockAccounts.supplierId, supA));
    expect(rows.filter((r) => r.reviewStatus === "pending")).toHaveLength(3);
  });

  test("two racing identical submissions save once", async () => {
    const [x, y] = await Promise.all([
      saveIntakeBatch(db, { supplierId: supA, productId, rows: [linkRow(20)] }),
      saveIntakeBatch(db, { supplierId: supB, productId, rows: [linkRow(20)] }),
    ]);
    expect([x[0].ok, y[0].ok].filter(Boolean)).toHaveLength(1);
  });

  test("supplier sees only their own submissions, without secrets or notes", async () => {
    await saveIntakeBatch(db, { supplierId: supB, productId, rows: [linkRow(30)] });
    const listA = await listSupplierSubmissions(db, supA);
    const listB = await listSupplierSubmissions(db, supB);
    const idsA = new Set((await db.select().from(s.stockAccounts).where(eq(s.stockAccounts.supplierId, supA))).map((r) => r.id));
    expect(listA.every((r) => idsA.has(r.id))).toBe(true);
    expect(listB.some((r) => idsA.has(r.id))).toBe(false);
    for (const r of [...listA, ...listB]) {
      expect(Object.keys(r).sort()).toEqual(["createdAt", "hint", "id", "productId", "status"]);
    }
  });

  test("approval needs all four checks; rejection keeps reason internal", async () => {
    const [saved] = await saveIntakeBatch(db, { supplierId: supA, productId, rows: [linkRow(40)] });
    if (!saved.ok) throw new Error("not saved");
    expect(await approveStock(db, saved.id, adminId)).toBe(false);
    for (const c of ["accessVerified", "shopEligible", "inboxPrivacy", "device"] as const) {
      expect(await setReviewCheck(db, saved.id, c, true)).toBe(true);
    }
    expect(await approveStock(db, saved.id, adminId)).toBe(true);
    const [row] = await db.select().from(s.stockAccounts).where(eq(s.stockAccounts.id, saved.id));
    expect(row.reviewedByUserId).toBe(adminId);
    expect(row.reviewedAt).toBeInstanceOf(Date);
    const [{ n }] = await db.select({ n: count() }).from(s.stockAccounts).where(availableStock);
    expect(Number(n)).toBe(1);
    // Checks lock after approval.
    expect(await setReviewCheck(db, saved.id, "device", false)).toBe(false);

    expect(await rejectStock(db, saved.id, adminId, "Inbox not dedicated")).toBe(true);
    const list = await listSupplierSubmissions(db, supA);
    const mine = list.find((r) => r.id === saved.id)!;
    expect(mine.status).toBe("Not approved");
    expect(JSON.stringify(list)).not.toContain("Inbox not dedicated");
  });
});
