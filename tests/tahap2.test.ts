import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { akunRepository } from "../src/repositories/akun.repository";
import { auditRepository } from "../src/repositories/audit.repository";
import { produkRepository } from "../src/repositories/produk.repository";
import { tokoRepository } from "../src/repositories/toko.repository";
import { akunService } from "../src/services/akun.service";
import { dashboardService } from "../src/services/dashboard.service";
import { laporanTokoService } from "../src/services/laporanToko.service";
import { pengajuanService } from "../src/services/pengajuan.service";
import type { Produk, Toko } from "../src/types";
import { BEARER, fakeUser, loginAs } from "./helpers";

const app = createApp();
const originalAuditLog = prisma.auditLog;

afterEach(() => {
  mock.restoreAll();
  Object.defineProperty(prisma, "auditLog", { value: originalAuditLog, configurable: true, writable: true });
});

const makeToko = (overrides: Partial<Toko> = {}): Toko => ({
  id: 1,
  slug: "keramik-sari",
  nama: "Keramik Sari",
  nib: "-",
  keterangan: "",
  pemilik: "Ibu Sari",
  whatsapp: "628123456789",
  lokasiGang: "Gg. IX",
  wilayah: "Gang IX",
  alamat: "Jl. MT Haryono Gg. IX",
  koordinat: "-7.9421, 112.6087",
  spesialisasi: "Gerabah",
  kategori: ["Gerabah"],
  jumlahProduk: 2,
  tahunBerdiri: 2012,
  deskripsi: "Studio gerabah tradisional Dinoyo.",
  jamBuka: "09.00 - 17.00",
  status: "terverifikasi",
  foto: "/images/sampul-galeri.jpg",
  galeri: [],
  aktifPublik: true,
  akreditasi: true,
  diperbarui: new Date().toISOString(),
  ...overrides,
});

const makeProduk = (overrides: Partial<Produk> = {}): Produk => ({
  id: 10,
  nama: "Vas Terakota",
  sku: "VT-01",
  tokoSlug: "keramik-sari",
  teknik: "Putar Tangan",
  foto: "/images/sampul-galeri.jpg",
  toko: { nama: "Keramik Sari", inisial: "KS", pengrajin: "Ibu Sari" },
  kategori: "Keramik Hias",
  bahan: "Tanah Liat",
  harga: 120_000,
  catatanHarga: "Per unit",
  status: "tersedia",
  stokLabel: "Tersedia",
  lokasiStok: "Rak A",
  aktifPublik: true,
  ...overrides,
});

describe("Tahap 2 P1-1: Live /api/laporan-toko service & endpoint", () => {
  it("computes live shop, product, price average, category distribution, and WIB-bucketed WhatsApp clicks without dummy fields", async () => {
    const pengrajin = fakeUser("pengrajin", { tokoSlugs: ["keramik-sari"] });
    loginAs(pengrajin);

    mock.method(tokoRepository, "findMany", async () => [makeToko()]);
    mock.method(produkRepository, "findMany", async () => [
      makeProduk({ id: 1, harga: 100_000, status: "tersedia", kategori: "Keramik Hias" }),
      makeProduk({ id: 2, harga: 200_000, status: "preorder", kategori: "Gerabah" }),
    ]);

    const now = new Date();
    const prevClick = new Date(now.getTime() - 8 * 86_400_000);
    Object.defineProperty(prisma, "auditLog", {
      configurable: true,
      writable: true,
      value: {
        findMany: async () => [
          { target: "keramik-sari", createdAt: prevClick },
          { target: "keramik-sari", createdAt: now },
          { target: "keramik-sari", createdAt: now },
        ],
      },
    });

    const res7 = await request(app).get("/api/laporan-toko?periode=7").set(BEARER);
    assert.equal(res7.status, 200);
    const data7 = res7.body.data;
    assert.equal(data7.sumber, "pelacakan");
    assert.equal(data7.periode, 7);
    assert.equal(data7.tren.length, 7);
    assert.deepEqual(data7.ringkasan.toko, { total: 1, terverifikasi: 1, aktifPublik: 1 });
    assert.deepEqual(data7.ringkasan.produk, { total: 2, tersedia: 1, preorder: 1, habis: 0, rataHarga: 150_000 });
    assert.equal(data7.ringkasan.klikWhatsapp.nilai, 2);
    assert.equal(data7.ringkasan.klikWhatsapp.periodeSebelumnya, 1);
    assert.equal(data7.ringkasan.klikWhatsapp.pertumbuhan, 100);
    assert.equal(data7.perToko[0].jumlahProduk, 2);
    assert.equal(data7.perToko[0].klikWhatsapp, 2);
    assert.equal(data7.sebaranKategori.length, 2);
    assert.equal("kunjungan" in data7.ringkasan, false);
    assert.equal("jamRamai" in data7, false);
    assert.equal("ulasan" in data7, false);

    const data30 = await laporanTokoService.laporan(pengrajin, 30);
    assert.equal(data30.tren.length, 6);
    const data90 = await laporanTokoService.laporan(pengrajin, 90);
    assert.equal(data90.tren.length, 6);
  });
});

describe("Tahap 2 P1-2 & P1-3: Live activity logs & Dashboard 4th KPI card", () => {
  it("dashboardService.get returns live aktivitas and statistik.whatsapp (no statistik.reservasi)", async () => {
    const admin = fakeUser("admin");
    mock.method(tokoRepository, "ringkasan", async () => ({
      total: 5,
      terverifikasi: 4,
      menunggu: 1,
      nonaktif: 0,
      katalogAktif: 12,
    }));
    mock.method(produkRepository, "ringkasan", async () => ({
      totalKoleksi: 12,
      pengrajin: 4,
      stokTersedia: 10,
      preOrder: 1,
      habis: 1,
      aktifPublik: 11,
    }));
    mock.method(produkRepository, "kategori", async () => ["Gerabah"]);
    mock.method(akunService, "ringkasan", async () => ({
      total: 4,
      aktif: 4,
      menunggu: 0,
      sesiHariIni: 2,
      tokoAktif: 4,
      persenAktifPekan: 100,
    }));
    mock.method(pengajuanService, "findAll", async () => []);
    mock.method(auditRepository, "latest", async () => null);
    mock.method(auditRepository, "recentAll", async () => [
      {
        id: "42",
        aksi: "produk:create",
        target: "Vas Dinoyo",
        detail: "keramik-sari",
        createdAt: new Date("2026-11-29T03:00:00Z"),
        oleh: "Ibu Sari",
      },
    ]);

    const now = new Date();
    Object.defineProperty(prisma, "auditLog", {
      configurable: true,
      writable: true,
      value: {
        findMany: async () => [
          { target: "keramik-sari", createdAt: now },
          { target: "keramik-sari", createdAt: now },
        ],
      },
    });

    const dash = await dashboardService.ringkasan(admin);
    assert.equal("reservasi" in dash.statistik, false);
    assert.deepEqual(dash.statistik.whatsapp, {
      nilai: 2,
      catatan: "Total klik WhatsApp 7 hari terakhir",
      lencana: "7 hari",
    });
    assert.equal(dash.aktivitas.length, 1);
    assert.equal(dash.aktivitas[0].judul, "Produk baru ditambahkan");
    assert.equal(dash.aktivitas[0].oleh, "Ibu Sari");
  });

  it("GET /api/akun exposes meta.riwayat mapped from account & auth audit logs", async () => {
    loginAs(fakeUser("admin"));
    mock.method(akunRepository, "findMany", async () => []);
    mock.method(akunRepository, "ringkasan", async () => ({
      total: 1,
      aktif: 1,
      menunggu: 0,
      sesiHariIni: 1,
      tokoAktif: 1,
      persenAktifPekan: 100,
    }));
    mock.method(auditRepository, "recentAll", async () => [
      {
        id: "99",
        aksi: "auth:login",
        target: "Ibu Sari",
        detail: "Panel Pengrajin",
        createdAt: new Date("2026-11-29T04:00:00Z"),
        oleh: "Ibu Sari",
      },
    ]);

    const res = await request(app).get("/api/akun").set(BEARER);
    assert.equal(res.status, 200);
    assert.equal(res.body.meta.riwayat.length, 1);
    assert.equal(res.body.meta.riwayat[0].judul, "Login ke panel");
    assert.equal(res.body.meta.riwayat[0].jenis, "akun");
  });
});

describe("Tahap 2 P1-5: Live jumlahProduk & produkRepository.ringkasan.aktifPublik", () => {
  it("tokoRepository computes live _count.produk and katalogAktif; produkRepository returns aktifPublik without suhuBakar", async () => {
    const admin = fakeUser("admin");
    const fakeTokoDb = {
      toko: {
        findMany: async () => [
          {
            ...makeToko({ jumlahProduk: 999 }),
            kategori: [{ kategori: "Gerabah" }],
            gambar: [],
            _count: { produk: 4 },
            badge: null,
            stempel: null,
            fotoKtp: null,
            diperbarui: new Date("2026-11-29T00:00:00Z"),
          },
        ],
        groupBy: async () => [{ status: "terverifikasi", _count: { _all: 2 } }],
      },
      produk: {
        count: async () => 7,
      },
    };

    const list = await tokoRepository.findMany(fakeTokoDb as never, admin);
    assert.equal(list[0].jumlahProduk, 4);

    const tokoSummary = await tokoRepository.ringkasan(fakeTokoDb as never, admin);
    assert.equal(tokoSummary.katalogAktif, 7);

    const fakeProdukDb = {
      produk: {
        count: async ({ where }: { where: Record<string, unknown> }) => {
          if (where.aktifPublik === true) return 9;
          if (where.status === "tersedia") return 8;
          if (where.status === "preorder") return 2;
          if (where.status === "habis") return 1;
          return 11;
        },
        groupBy: async () => [{ tokoId: 1 }, { tokoId: 2 }],
      },
    };

    const produkSummary = await produkRepository.ringkasan(fakeProdukDb as never, admin);
    assert.equal(produkSummary.aktifPublik, 9);
    assert.equal("suhuBakar" in produkSummary, false);
  });
});

describe("Tahap 2 P1-7: Authenticated GET rate limiter separation", () => {
  it("applies generous authenticatedReadLimiter (>= 1200) on GET with session cookie or Authorization, keeping strict limit on anonymous/public/POST", async () => {
    loginAs(fakeUser("admin"));
    mock.method(produkRepository, "findMany", async () => []);
    mock.method(produkRepository, "ringkasan", async () => ({
      totalKoleksi: 0,
      pengrajin: 0,
      stokTersedia: 0,
      preOrder: 0,
      habis: 0,
      aktifPublik: 0,
    }));
    mock.method(produkRepository, "kategori", async () => []);

    const authBearerRes = await request(app).get("/api/produk").set(BEARER);
    assert.equal(authBearerRes.status, 200);
    assert.ok(Number(authBearerRes.headers["ratelimit-limit"]) >= 1200);

    const authCookieRes = await request(app).get("/api/produk").set("Cookie", "dinoyo_session=opaque-token");
    assert.ok(Number(authCookieRes.headers["ratelimit-limit"]) >= 1200);

    const anonRes = await request(app).get("/api/produk");
    assert.equal(anonRes.status, 401);
    assert.ok(Number(anonRes.headers["ratelimit-limit"]) < 1200);
  });
});
