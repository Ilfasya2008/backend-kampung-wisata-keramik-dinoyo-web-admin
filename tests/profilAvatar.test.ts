import { BEARER, fakeUser, PNG_1PX } from "./helpers";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { storage } from "../src/lib/storage";
import { auditRepository } from "../src/repositories/audit.repository";
import { produkRepository } from "../src/repositories/produk.repository";
import { userRepository } from "../src/repositories/user.repository";

const app = createApp();
const AVATAR_LAMA = "https://abc123.public.blob.vercel-storage.com/avatar/user-2-lama.png";
const AVATAR_BARU = "https://abc123.public.blob.vercel-storage.com/avatar/user-2-baru.png";

const originalTransaction = prisma.$transaction;
afterEach(() => {
  mock.restoreAll();
  prisma.$transaction = originalTransaction;
});

describe("Foto profil di /api/auth/profil/avatar", () => {
  it("PUT mengunggah avatar, menyimpannya di profil & sesi (/me), lalu DELETE menghapusnya beserta blob", async () => {
    let currentAvatar: string | null = AVATAR_LAMA;
    const user = fakeUser("pengrajin");

    prisma.$transaction = (async (work: (tx: unknown) => unknown) => work({})) as typeof prisma.$transaction;
    mock.method(userRepository, "findBySessionHash", async () => ({
      id: user.id,
      nama: user.nama,
      sapaan: user.sapaan,
      email: user.email,
      role: user.role,
      avatar: currentAvatar,
      akunId: 10,
      akunStatus: "aktif" as const,
      hasPendingKtpCorrection: false,
      tokoSlugs: user.tokoSlugs,
    }));
    mock.method(userRepository, "findAvatar", async () => currentAvatar);
    const updateAvatar = mock.method(userRepository, "updateAvatar", async (_db: unknown, _id: number, avatar: string | null) => {
      currentAvatar = avatar;
    });
    const audit = mock.method(auditRepository, "insert", async () => undefined);
    const upload = mock.method(storage, "upload", async () => ({
      url: AVATAR_BARU,
      pathname: "avatar/user-2-baru.png",
    }));
    const remove = mock.method(storage, "remove", async () => undefined);

    mock.method(userRepository, "findProfil", async () => ({
      nama: user.nama,
      sapaan: user.sapaan,
      email: user.email,
      username: "pengrajin",
      avatar: currentAvatar,
      lastLoginAt: new Date("2026-11-01T10:00:00Z"),
      akun: null,
      toko: [],
    }));
    mock.method(userRepository, "listSessions", async () => []);
    mock.method(auditRepository, "recentFor", async () => []);
    mock.method(auditRepository, "lastByUser", async () => null);
    mock.method(auditRepository, "countByUser", async () => 0);
    mock.method(produkRepository, "ringkasan", async () => ({
      totalKoleksi: 0,
      pengrajin: 0,
      stokTersedia: 0,
      preOrder: 0,
      habis: 0,
      aktifPublik: 0,
    }));

    const putRes = await request(app)
      .put("/api/auth/profil/avatar")
      .set(BEARER)
      .set("Content-Type", "image/png")
      .send(PNG_1PX);

    assert.equal(putRes.status, 200);
    assert.equal(putRes.body.message, "Foto profil berhasil diperbarui");
    assert.deepEqual(putRes.body.data, { avatar: AVATAR_BARU });
    assert.equal(upload.mock.calls[0].arguments[0], `avatar/user-${user.id}.png`);
    assert.equal(updateAvatar.mock.calls[0].arguments[2], AVATAR_BARU);
    assert.equal(audit.mock.calls[0].arguments[1]?.aksi, "akun:avatar");
    assert.deepEqual(remove.mock.calls.map((c) => c.arguments[0]), [AVATAR_LAMA]);

    const meRes = await request(app).get("/api/auth/me").set(BEARER);
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.data.avatar, AVATAR_BARU);

    const profilRes = await request(app).get("/api/auth/profil").set(BEARER);
    assert.equal(profilRes.status, 200);
    assert.equal(profilRes.body.data.avatar, AVATAR_BARU);

    const delRes = await request(app).delete("/api/auth/profil/avatar").set(BEARER);
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.message, "Foto profil dihapus");
    assert.deepEqual(delRes.body.data, { avatar: null });
    assert.equal(currentAvatar, null);
    assert.deepEqual(remove.mock.calls.map((c) => c.arguments[0]), [AVATAR_LAMA, AVATAR_BARU]);
  });

  it("kompensasi: menghapus blob baru jika transaksi database gagal", async () => {
    const user = fakeUser("admin");
    prisma.$transaction = (async () => {
      throw new Error("transaksi gagal");
    }) as typeof prisma.$transaction;
    mock.method(userRepository, "findBySessionHash", async () => ({
      id: user.id,
      nama: user.nama,
      sapaan: user.sapaan,
      email: user.email,
      role: user.role,
      avatar: null,
      akunId: null,
      akunStatus: null,
      hasPendingKtpCorrection: false,
      tokoSlugs: [],
    }));
    mock.method(storage, "upload", async () => ({ url: AVATAR_BARU, pathname: "avatar/user-1.png" }));
    const remove = mock.method(storage, "remove", async () => undefined);

    const res = await request(app)
      .put("/api/auth/profil/avatar")
      .set(BEARER)
      .set("Content-Type", "image/png")
      .send(PNG_1PX);

    assert.equal(res.status, 500);
    assert.deepEqual(remove.mock.calls.map((c) => c.arguments[0]), [AVATAR_BARU]);
  });
});
