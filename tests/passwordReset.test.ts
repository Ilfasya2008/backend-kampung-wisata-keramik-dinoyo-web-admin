import "./helpers";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, describe, it, mock } from "node:test";
import request from "supertest";
import { createApp } from "../src/app";
import { verifyPassword } from "../src/auth/password";
import { escapeHtml, mailer, type SendPasswordResetEmailInput } from "../src/lib/mailer";
import { prisma } from "../src/lib/prisma";
import { userRepository } from "../src/repositories/user.repository";
import { AKUN_AUDIT_ACTIONS } from "../src/services/akun.service";
import { toAktivitas } from "../src/utils/aktivitas";

const app = createApp();
const originalTx = prisma.$transaction;

afterEach(() => {
  mock.restoreAll();
  Object.defineProperty(prisma, "$transaction", { value: originalTx, configurable: true, writable: true });
});

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe("Self-Service Password Reset (/api/auth/lupa-sandi & /api/auth/reset-sandi)", () => {
  it("unknown or inactive email returns 200 neutral message without sending email (anti-enumeration)", async () => {
    mock.method(userRepository, "findByEmailForReset", async (email: string) => {
      if (email === "menunggu@dinoyo.id") {
        return {
          id: 9,
          nama: "Calon Pengrajin",
          email: "menunggu@dinoyo.id",
          username: "calon_pengrajin",
          akunId: 4,
          akunStatus: "menunggu" as const,
        };
      }
      return undefined;
    });
    const sendMail = mock.method(mailer, "sendPasswordResetEmail", async () => ({ ok: true, id: "mock-id" }));

    const unknownRes = await request(app)
      .post("/api/auth/lupa-sandi")
      .set("X-Forwarded-For", "198.51.100.10")
      .send({ email: "tidak.terdaftar@dinoyo.id" });

    assert.equal(unknownRes.status, 200);
    assert.equal(unknownRes.body.message, "Jika email terdaftar dan aktif, tautan atur ulang kata sandi telah dikirim.");
    assert.equal(sendMail.mock.callCount(), 0);

    const inactiveRes = await request(app)
      .post("/api/auth/lupa-sandi")
      .set("X-Forwarded-For", "198.51.100.11")
      .send({ email: "menunggu@dinoyo.id" });

    assert.equal(inactiveRes.status, 200);
    assert.equal(inactiveRes.body.message, "Jika email terdaftar dan aktif, tautan atur ulang kata sandi telah dikirim.");
    assert.equal(sendMail.mock.callCount(), 0);
  });

  it("active user stores SHA-256 token hash only, sends email with idempotencyKey, resets password, revokes sessions, and rejects token reuse", async () => {
    const activeUser = {
      id: 7,
      nama: "Siti Aminah",
      email: "siti@dinoyo.id",
      username: "siti_aminah",
      akunId: 3,
      akunStatus: "aktif" as const,
    };

    mock.method(userRepository, "findByEmailForReset", async (email: string) => (email === activeUser.email ? activeUser : undefined));

    const tokenTable = new Map<string, { tokenHash: string; userId: number; expiresAt: Date }>();
    const audits: Array<{ userId: number | null; aksi: string; target: string; detail?: string }> = [];
    let updatedPasswordHash = "";
    let sessionsDeletedForUserId: number | null = null;

    const tx = {
      passwordResetToken: {
        deleteMany: async ({ where }: { where: { userId: number } }) => {
          for (const [key, row] of tokenTable) {
            if (row.userId === where.userId) tokenTable.delete(key);
          }
          return { count: 1 };
        },
        create: async ({ data }: { data: { tokenHash: string; userId: number; expiresAt: Date } }) => {
          tokenTable.set(data.tokenHash, data);
          return data;
        },
        findUnique: async ({ where }: { where: { tokenHash: string } }) => {
          const row = tokenTable.get(where.tokenHash);
          if (!row) return null;
          return {
            ...row,
            user: {
              id: activeUser.id,
              nama: activeUser.nama,
              username: activeUser.username,
              email: activeUser.email,
              akunId: activeUser.akunId,
              akun: { status: activeUser.akunStatus },
            },
          };
        },
        delete: async ({ where }: { where: { tokenHash: string } }) => {
          tokenTable.delete(where.tokenHash);
          return {};
        },
      },
      user: {
        update: async ({ where, data }: { where: { id: number }; data: { passwordHash: string } }) => {
          assert.equal(where.id, activeUser.id);
          updatedPasswordHash = data.passwordHash;
          return {};
        },
      },
      session: {
        deleteMany: async ({ where }: { where: { userId: number } }) => {
          sessionsDeletedForUserId = where.userId;
          return { count: 2 };
        },
      },
      auditLog: {
        create: async ({ data }: { data: { userId: number | null; aksi: string; target: string; detail: string } }) => {
          audits.push(data);
          return {};
        },
      },
      $queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
        const hashArg = String(values.at(-1));
        return tokenTable.has(hashArg) ? [{ id: hashArg }] : [];
      },
    };

    Object.defineProperty(prisma, "$transaction", {
      configurable: true,
      writable: true,
      value: async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    });

    let sentPayload: SendPasswordResetEmailInput | null = null;
    const sendMail = mock.method(mailer, "sendPasswordResetEmail", async (input: SendPasswordResetEmailInput) => {
      sentPayload = input;
      return { ok: true, id: "re_test_123" };
    });

    const reqRes = await request(app)
      .post("/api/auth/lupa-sandi")
      .set("X-Forwarded-For", "198.51.100.20")
      .send({ email: "  SITI@Dinoyo.id " });

    assert.equal(reqRes.status, 200);
    assert.equal(sendMail.mock.callCount(), 1);
    assert.ok(sentPayload);
    const mailInput = sentPayload as SendPasswordResetEmailInput;
    assert.equal(mailInput.to, "siti@dinoyo.id");
    assert.equal(mailInput.expiresMinutes, 30);

    const parsedUrl = new URL(mailInput.resetUrl);
    assert.equal(parsedUrl.pathname, "/reset-sandi");
    const rawToken = parsedUrl.searchParams.get("token");
    assert.ok(rawToken && rawToken.length >= 43);

    const expectedHash = sha256(rawToken);
    assert.equal(tokenTable.has(rawToken), false, "raw token must never be stored in DB");
    assert.equal(tokenTable.has(expectedHash), true, "SHA-256 hash of token must be stored in DB");
    assert.equal(mailInput.idempotencyKey, `password-reset/${expectedHash.slice(0, 32)}`);
    assert.equal(audits.at(-1)?.aksi, "auth:reset-request");

    // Weak password rejected with 422 without invalidating token
    const weakRes = await request(app)
      .post("/api/auth/reset-sandi")
      .set("X-Forwarded-For", "198.51.100.21")
      .send({ token: rawToken, passwordBaru: "lemah123" });
    assert.equal(weakRes.status, 422);
    assert.equal(weakRes.body.error.details[0].field, "passwordBaru");
    assert.equal(tokenTable.has(expectedHash), true, "token remains usable after 422 validation error");

    // Valid reset updates password, deletes token, revokes sessions, writes audit
    const newPassword = "KeramikDinoyo2026!";
    const resetRes = await request(app)
      .post("/api/auth/reset-sandi")
      .set("X-Forwarded-For", "198.51.100.21")
      .send({ token: rawToken, passwordBaru: newPassword });

    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.body.message, "Kata sandi berhasil diatur ulang. Silakan masuk dengan kata sandi baru.");
    assert.equal(await verifyPassword(newPassword, updatedPasswordHash), true);
    assert.equal(tokenTable.size, 0, "token must be deleted after single use");
    assert.equal(sessionsDeletedForUserId, activeUser.id, "existing active sessions must be revoked");
    assert.equal(audits.at(-1)?.aksi, "auth:reset-password");

    // Reusing the same token fails with 400
    const reuseRes = await request(app)
      .post("/api/auth/reset-sandi")
      .set("X-Forwarded-For", "198.51.100.21")
      .send({ token: rawToken, passwordBaru: "SandiBaruLain99!" });
    assert.equal(reuseRes.status, 400);
  });

  it("expired token deletes the expired row and returns 400", async () => {
    const rawToken = "a".repeat(43);
    const tokenHash = sha256(rawToken);
    let deletedHash: string | null = null;

    const tx = {
      passwordResetToken: {
        findUnique: async () => ({
          tokenHash,
          userId: 5,
          expiresAt: new Date(Date.now() - 60_000),
          user: {
            id: 5,
            nama: "Budi",
            username: "budi_kriya",
            email: "budi@dinoyo.id",
            akunId: 2,
            akun: { status: "aktif" as const },
          },
        }),
        delete: async ({ where }: { where: { tokenHash: string } }) => {
          deletedHash = where.tokenHash;
          return {};
        },
      },
      $queryRaw: async () => [{ id: tokenHash }],
    };

    Object.defineProperty(prisma, "$transaction", {
      configurable: true,
      writable: true,
      value: async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    });

    const res = await request(app)
      .post("/api/auth/reset-sandi")
      .set("X-Forwarded-For", "198.51.100.30")
      .send({ token: rawToken, passwordBaru: "KeramikBaru2026!" });

    assert.equal(res.status, 400);
    assert.match(res.body.message, /tidak valid atau sudah kedaluwarsa/i);
    assert.equal(deletedHash, tokenHash);
  });

  it("maps reset audit labels and escapes HTML in email template", () => {
    assert.ok(AKUN_AUDIT_ACTIONS.includes("auth:reset-password"));
    assert.equal(
      toAktivitas({ id: "1", aksi: "auth:reset-request", target: "Siti", detail: "Permintaan tautan", createdAt: new Date(), oleh: "Siti" }).judul,
      "Permintaan reset kata sandi",
    );
    assert.equal(
      toAktivitas({ id: "2", aksi: "auth:reset-password", target: "Siti", detail: "Diatur ulang", createdAt: new Date(), oleh: "Siti" }).judul,
      "Kata sandi diatur ulang via email",
    );
    assert.equal(escapeHtml(`<script>alert("xss")</script>`), "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
  });
});
