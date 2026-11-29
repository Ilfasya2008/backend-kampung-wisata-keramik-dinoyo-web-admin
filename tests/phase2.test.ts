import { BEARER, PNG_1PX, fakeUser, loginAs } from "./helpers";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import request from "supertest";
import { createApp } from "../src/app";
import { hashPassword } from "../src/auth/password";
import { sessionStore } from "../src/auth/sessionStore";
import { prisma } from "../src/lib/prisma";
import { storage } from "../src/lib/storage";
import { auditRepository } from "../src/repositories/audit.repository";
import { pengajuanRepository } from "../src/repositories/pengajuan.repository";
import { produkRepository } from "../src/repositories/produk.repository";
import { userRepository } from "../src/repositories/user.repository";
import { akunRepository } from "../src/repositories/akun.repository";
import { akunService } from "../src/services/akun.service";
import { authService } from "../src/services/auth.service";
import { dashboardService } from "../src/services/dashboard.service";
import { pengajuanService } from "../src/services/pengajuan.service";
import { produkService } from "../src/services/produk.service";
import { tokoRepository } from "../src/repositories/toko.repository";
import { toAktivitas } from "../src/utils/aktivitas";

const app = createApp();

const originalTx = prisma.$transaction;
const originalToko = prisma.toko;
const originalAuditLog = prisma.auditLog;

afterEach(() => {
  mock.restoreAll();
  Object.defineProperty(prisma, "$transaction", { value: originalTx, configurable: true, writable: true });
  Object.defineProperty(prisma, "toko", { value: originalToko, configurable: true, writable: true });
  Object.defineProperty(prisma, "auditLog", { value: originalAuditLog, configurable: true, writable: true });
});

describe("Phase 2: KTP correction & pengajuan verification", () => {
  it("POST /api/pengajuan/:slug/foto-ktp passes requireJson (not 415) and updates akun.fotoKtp", async () => {
    loginAs(fakeUser("pengrajin", { izin: ["beranda:read"] }));
    mock.method(pengajuanService, "assertCanReplaceKtp", async () => "3573010101920001");
    mock.method(storage, "upload", async (pathname: string) => ({ url: `https://blob.test/${pathname}`, pathname }));
    mock.method(storage, "removePrivate", async () => {});

    let akunUpdatedWith: unknown = null;
    const tx = {
      user: {
        findUnique: async () => ({ akunId: 10 }),
        findMany: async () => [{ id: 2 }],
      },
      akun: {
        findUnique: async () => ({ nik: "3573010101920001" }),
        update: async (args: unknown) => {
          akunUpdatedWith = args;
          return {};
        },
      },
      pengajuan: {
        findFirst: async () => ({ id: 5 }),
        findUnique: async () => ({ fotoKtp: "ktp/lama.png", koreksiAlasan: "Foto buram", status: "menunggu" }),
        update: async () => ({}),
      },
      $queryRaw: async () => [{ id: 5 }],
    };
    Object.defineProperty(prisma, "$transaction", {
      configurable: true,
      writable: true,
      value: async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    });
    mock.method(auditRepository, "insert", async () => {});

    const res = await request(app)
      .post("/api/pengajuan/toko-uji/foto-ktp")
      .set(BEARER)
      .set("Content-Type", "image/png")
      .send(PNG_1PX);

    assert.equal(res.status, 200);
    assert.equal((akunUpdatedWith as { where: { id: number }; data: { fotoKtp: string } }).where.id, 10);
    assert.match((akunUpdatedWith as { data: { fotoKtp: string } }).data.fotoKtp, /^ktp\/koreksi\/\d+\.png$/);
  });

  it("pending menunggu user with koreksiAlasan can login with ['beranda:read'], while normal menunggu stays 403", async () => {
    const passwordHash = await hashPassword("SandiKuat123!");
    let pendingCorrection = true;
    mock.method(userRepository, "findByIdentifier", async () => ({
      id: 2,
      nama: "Pengrajin Uji",
      sapaan: "Uji",
      email: "uji@test.id",
      role: "pengrajin" as const,
      passwordHash,
      akunId: 10,
      akunStatus: "menunggu" as const,
      hasPendingKtpCorrection: pendingCorrection,
    }));
    mock.method(sessionStore, "create", async () => ({ token: "tok-1", expiresAt: new Date(Date.now() + 60_000) }));
    mock.method(sessionStore, "purgeExpired", async () => {});
    mock.method(userRepository, "touchLastLogin", async () => {});
    mock.method(akunRepository, "touchTerakhirAktif", async () => {});
    mock.method(userRepository, "findBySessionHash", async () => ({
      id: 2,
      nama: "Pengrajin Uji",
      sapaan: "Uji",
      email: "uji@test.id",
      role: "pengrajin" as const,
      avatar: null,
      akunId: 10,
      akunStatus: "menunggu" as const,
      hasPendingKtpCorrection: true,
      tokoSlugs: [],
    }));

    const ok = await authService.login({
      identifier: "uji@test.id",
      password: "SandiKuat123!",
      remember: false,
      client: { ipAddress: "127.0.0.1", userAgent: "test" },
    });
    assert.deepEqual(ok.user.izin, ["beranda:read"]);

    pendingCorrection = false;
    await assert.rejects(
      () =>
        authService.login({
          identifier: "uji@test.id",
          password: "SandiKuat123!",
          remember: false,
          client: { ipAddress: "127.0.0.1", userAgent: "test" },
        }),
      (err: { status?: number; message?: string }) => err.status === 403 && /belum diaktifkan/.test(err.message ?? ""),
    );
  });

  it("verifying pengajuan whose toko already exists preserves fotoKtp and nik", async () => {
    let tokoUpdateData: Record<string, unknown> | null = null;
    const tx = {
      toko: {
        findFirst: async () => ({ id: 42 }),
        update: async (args: { data: Record<string, unknown> }) => {
          tokoUpdateData = args.data;
          return {};
        },
      },
      akun: {
        findFirst: async () => ({ id: 10 }),
        update: async () => ({}),
      },
      user: { findFirst: async () => ({ id: 2 }) },
      userToko: { upsert: async () => ({}) },
    };
    Object.defineProperty(prisma, "$transaction", {
      configurable: true,
      writable: true,
      value: async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    });
    mock.method(pengajuanRepository, "lockBySlug", async () => ({
      id: 7,
      slug: "toko-uji",
      nama: "Toko Uji",
      lokasiGang: "Gang 1",
      pengrajin: "Ibu Uji",
      keahlian: "Putar",
      nik: "3573010101920001",
      fotoKtp: "ktp/koreksi/baru.png",
      whatsapp: "081234567890",
      foto: "/images/sampul-galeri.jpg",
      diajukanPada: new Date(),
      status: "menunggu" as const,
      koreksiAlasan: null,
    }));
    mock.method(pengajuanRepository, "remove", async () => {});
    mock.method(auditRepository, "insert", async () => {});

    await pengajuanService.putuskan(fakeUser("admin"), "toko-uji", "verifikasi");
    assert.deepEqual(tokoUpdateData, {
      status: "terverifikasi",
      aktifPublik: true,
      fotoKtp: "ktp/koreksi/baru.png",
      nik: "3573010101920001",
    });
  });
});

describe("Phase 2: Product partial update & RBAC produk:update", () => {
  it("PATCH /api/produk/:id preserves count on status change and updates stokLabel without passing stok", async () => {
    loginAs(fakeUser("pengrajin"));
    let updatedPayload: Record<string, unknown> = {};
    let currentStatus: "tersedia" | "preorder" | "habis" = "tersedia";
    let currentStokLabel = "Tersedia (15 pcs)";

    const tx = {};
    Object.defineProperty(prisma, "$transaction", {
      configurable: true,
      writable: true,
      value: async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    });
    mock.method(produkRepository, "lockById", async () => ({
      id: 1,
      nama: "Vas Dinoyo",
      tokoId: 1,
      foto: "/images/x.jpg",
      status: currentStatus,
      stokLabel: currentStokLabel,
    }));
    mock.method(produkRepository, "update", async (_db: unknown, _id: number, data: Record<string, unknown>) => {
      updatedPayload = data;
      if (typeof data.status === "string") currentStatus = data.status as typeof currentStatus;
      if (typeof data.stokLabel === "string") currentStokLabel = data.stokLabel;
      return {} as never;
    });
    mock.method(auditRepository, "insert", async () => {});
    mock.method(produkService, "findById", async () => ({
      id: 1,
      nama: "Vas Dinoyo",
      sku: "DNY-VAS-001",
      tokoSlug: "toko-uji",
      teknik: "Putar",
      foto: "/images/x.jpg",
      toko: { nama: "Toko Uji", inisial: "TU", pengrajin: "Uji" },
      kategori: "Vas",
      bahan: "Tanah Liat",
      harga: 50000,
      catatanHarga: "",
      status: currentStatus,
      stokLabel: currentStokLabel,
      lokasiStok: "Rak 1",
      aktifPublik: true,
    }));

    const res1 = await request(app).patch("/api/produk/1").set(BEARER).send({ status: "preorder" });
    assert.equal(res1.status, 200);
    assert.equal("stok" in updatedPayload, false);
    assert.equal(updatedPayload.stokLabel, "Pre-order (15 slot)");

    const res2 = await request(app).patch("/api/produk/1").set(BEARER).send({ stok: 12 });
    assert.equal(res2.status, 200);
    assert.equal("stok" in updatedPayload, false);
    assert.equal(updatedPayload.stokLabel, "Pre-order (12 slot)");
  });

  it("POST /api/produk & PATCH /api/produk/:id accept custom teknik + empty lokasiStok and reject short teknik with 422", async () => {
    loginAs(fakeUser("pengrajin", { tokoSlugs: ["toko-uji"] }));
    let insertedPayload: Record<string, unknown> = {};
    let updatedPayload: Record<string, unknown> = {};

    const tx = {};
    Object.defineProperty(prisma, "$transaction", {
      configurable: true,
      writable: true,
      value: async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    });
    mock.method(produkRepository, "kategoriExists", async () => true);
    mock.method(tokoRepository, "lockBySlug", async () => ({ id: 1, nama: "Toko Uji", slug: "toko-uji" }));
    mock.method(tokoRepository, "findLabelForProduk", async () => ({ pemilik: "Ibu Uji" }));
    mock.method(produkRepository, "insert", async (_db: unknown, data: Record<string, unknown>) => {
      insertedPayload = data;
      return 77;
    });
    mock.method(produkRepository, "setSku", async () => {});
    mock.method(tokoRepository, "adjustJumlahProduk", async () => {});
    mock.method(produkRepository, "lockById", async () => ({
      id: 77,
      nama: "Vas Raku",
      tokoId: 1,
      foto: "/images/x.jpg",
      status: "tersedia" as const,
      stokLabel: "Tersedia (5 pcs)",
    }));
    mock.method(produkRepository, "update", async (_db: unknown, _id: number, data: Record<string, unknown>) => {
      updatedPayload = data;
      return {} as never;
    });
    mock.method(auditRepository, "insert", async () => {});
    mock.method(produkService, "findById", async () => ({
      id: 77,
      nama: "Vas Raku",
      sku: "DNY-VAS-077",
      tokoSlug: "toko-uji",
      teknik: "Pembakaran Raku",
      foto: "/images/sampul-galeri.jpg",
      toko: { nama: "Toko Uji", inisial: "TU", pengrajin: "Ibu Uji" },
      kategori: "Vas",
      bahan: "Stoneware",
      harga: 85_000,
      catatanHarga: "",
      status: "tersedia",
      stokLabel: "Tersedia (5 pcs)",
      lokasiStok: "",
      aktifPublik: true,
    }));

    const validBody = {
      tokoSlug: "toko-uji",
      nama: "Vas Raku",
      kategori: "Vas",
      teknik: "Pembakaran Raku",
      bahan: "Stoneware",
      harga: 85_000,
      status: "tersedia",
      stok: 5,
      lokasiStok: "",
    };

    const createRes = await request(app).post("/api/produk").set(BEARER).send(validBody);
    assert.equal(createRes.status, 201);
    assert.equal(insertedPayload.teknik, "Pembakaran Raku");
    assert.equal(insertedPayload.lokasiStok, "");

    const badCreate = await request(app).post("/api/produk").set(BEARER).send({ ...validBody, teknik: "ab" });
    assert.equal(badCreate.status, 422);

    const patchRes = await request(app).patch("/api/produk/77").set(BEARER).send({ teknik: "Glasir Abu Jerami", lokasiStok: "" });
    assert.equal(patchRes.status, 200);
    assert.equal(updatedPayload.teknik, "Glasir Abu Jerami");
    assert.equal(updatedPayload.lokasiStok, "");

    const badPatch = await request(app).patch("/api/produk/77").set(BEARER).send({ teknik: "ab" });
    assert.equal(badPatch.status, 422);
  });
});

describe("Phase 2: Public analytics hardening", () => {
  it("POST /api/analytics/whatsapp rejects non-string input with 422 and skips auditLog for nonexistent slugs", async () => {
    let auditCreated = false;
    Object.defineProperty(prisma, "toko", {
      configurable: true,
      writable: true,
      value: { findFirst: async () => null },
    });
    Object.defineProperty(prisma, "auditLog", {
      configurable: true,
      writable: true,
      value: {
        create: async () => {
          auditCreated = true;
          return {};
        },
      },
    });

    const badType = await request(app).post("/api/analytics/whatsapp").send({ tokoSlug: 123, sumber: { nested: true } });
    assert.equal(badType.status, 422);
    assert.equal(auditCreated, false);

    const missing = await request(app).post("/api/analytics/whatsapp").send({ tokoSlug: "toko-tidak-ada" });
    assert.equal(missing.status, 404);
    assert.equal(auditCreated, false);
  });
});

describe("Phase 3 & 4: Activity labels & dashboard hardening", () => {
  it("toAktivitas maps produk:update, produk:public, pengajuan:koreksi, and pengajuan:ktp-diganti without typos", () => {
    const base = { id: "1", target: "toko-uji", detail: "", createdAt: new Date("2026-11-28T05:00:00Z"), oleh: "Admin" };

    const update = toAktivitas({ ...base, aksi: "produk:update" });
    assert.equal(update.judul, "Data produk diperbarui");
    assert.equal(update.jenis, "produk");

    const pub = toAktivitas({ ...base, aksi: "produk:public" });
    assert.equal(pub.judul, "Visibilitas produk diubah");
    assert.equal(pub.jenis, "produk");

    const koreksi = toAktivitas({ ...base, aksi: "pengajuan:koreksi" });
    assert.equal(koreksi.judul, "Perbaikan KTP diminta admin");
    assert.equal(koreksi.jenis, "verifikasi");

    const ktp = toAktivitas({ ...base, aksi: "pengajuan:ktp-diganti" });
    assert.equal(ktp.judul, "Foto KTP perbaikan diunggah");
    assert.equal(ktp.jenis, "verifikasi");
  });

  it("dashboardService.ringkasan strips akunId, buckets WhatsApp clicks in WIB, computes growth, and removes dummy fallbacks", async () => {
    const wibFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" });
    const todayWibStart = new Date(`${wibFmt.format(new Date())}T00:00:00+07:00`);
    // 00:30 WIB on today's WIB date is 17:30 UTC of the previous UTC date — catches UTC vs WIB bucketing bugs.
    const earlyMorningWibToday = new Date(todayWibStart.getTime() + 30 * 60_000);
    const prevWeekClick = new Date(todayWibStart.getTime() - 8 * 86_400_000 + 60_000);

    mock.method(tokoRepository, "ringkasan", async () => ({ total: 6, terverifikasi: 4, menunggu: 1, nonaktif: 1, katalogAktif: 20 }));
    mock.method(produkRepository, "ringkasan", async () => ({ totalKoleksi: 20, stokTersedia: 15, tokoAktif: 4, habis: 2, preorder: 3 }));
    mock.method(produkRepository, "kategori", async () => [{ nama: "Vas", jumlah: 20 }]);
    mock.method(akunService, "ringkasan", async () => ({ total: 12, aktif: 9, menunggu: 2, sesiHariIni: 3, tokoAktif: 4, persenAktifPekan: 75 }));
    mock.method(pengajuanService, "findAll", async () => []);
    mock.method(auditRepository, "latest", async () => null);
    Object.defineProperty(prisma, "auditLog", {
      configurable: true,
      writable: true,
      value: {
        findMany: async () => [
          { createdAt: prevWeekClick },
          { createdAt: earlyMorningWibToday },
          { createdAt: new Date(earlyMorningWibToday.getTime() + 60_000) },
        ],
      },
    });

    const adminWithInternalLink = { ...fakeUser("admin"), akunId: 99 };
    const result = await dashboardService.ringkasan(adminWithInternalLink);

    assert.equal("akunId" in result.admin, false);
    assert.equal(result.verifikasi.totalPendaftarTahunIni, 12);
    assert.deepEqual(result.verifikasi.terakhirDisetujui, {
      nama: "Belum ada verifikasi",
      catatan: "Belum ada pengajuan yang diverifikasi",
    });
    assert.equal(result.kelasAkhirPekan.catatan, "4 studio terverifikasi aktif menerima kunjungan");
    assert.equal(result.whatsapp.totalKlik, 2);
    assert.equal(result.whatsapp.pertumbuhan, 100);
    assert.equal(result.whatsapp.harian[6].nilai, 2);
  });
});
