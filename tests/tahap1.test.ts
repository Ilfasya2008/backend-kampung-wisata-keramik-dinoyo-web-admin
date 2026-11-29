import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { afterEach, describe, it, mock } from "node:test";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { storage } from "../src/lib/storage";
import { auditRepository } from "../src/repositories/audit.repository";
import { produkRepository } from "../src/repositories/produk.repository";
import { tokoRepository } from "../src/repositories/toko.repository";
import { akunService } from "../src/services/akun.service";
import { berandaService } from "../src/services/beranda.service";
import { dashboardService } from "../src/services/dashboard.service";
import { laporanService } from "../src/services/laporan.service";
import { laporanTokoService } from "../src/services/laporanToko.service";
import { pengajuanService } from "../src/services/pengajuan.service";
import { DEFAULT_TOKO, tokoService } from "../src/services/toko.service";
import type { Toko, TokoInput } from "../src/types";
import { BEARER, fakeUser, loginAs } from "./helpers";

const app = createApp();
const originalTx = prisma.$transaction;
const originalToko = prisma.toko;
const originalProduk = prisma.produk;
const originalAkun = prisma.akun;
const originalUser = prisma.user;
const originalAuditLog = prisma.auditLog;

afterEach(() => {
  mock.restoreAll();
  Object.defineProperty(prisma, "$transaction", { value: originalTx, configurable: true, writable: true });
  Object.defineProperty(prisma, "toko", { value: originalToko, configurable: true, writable: true });
  Object.defineProperty(prisma, "produk", { value: originalProduk, configurable: true, writable: true });
  Object.defineProperty(prisma, "akun", { value: originalAkun, configurable: true, writable: true });
  Object.defineProperty(prisma, "user", { value: originalUser, configurable: true, writable: true });
  Object.defineProperty(prisma, "auditLog", { value: originalAuditLog, configurable: true, writable: true });
});

const sampleTokoInput: TokoInput = {
  ...DEFAULT_TOKO,
  nama: "Studio Uji Dinoyo",
  pemilik: "Ibu Sari",
  tahunBerdiri: 2015,
  wilayah: "Gang IX",
  whatsapp: "+62 812-3341-9081",
  jamBuka: "09.00 - 17.00",
};

const sampleTokoDto = (overrides: Partial<Toko> = {}): Toko => ({
  id: 1,
  slug: "studio-uji-dinoyo",
  nama: "Studio Uji Dinoyo",
  nib: "1234567890",
  keterangan: "Aktif",
  pemilik: "Ibu Sari",
  whatsapp: "+62 812-3341-9081",
  lokasiGang: "Gang IX",
  wilayah: "Gang IX",
  alamat: "Jl. MT Haryono Gg. IX No. 12",
  koordinat: "-7.9421, 112.6087",
  spesialisasi: "Gerabah",
  kategori: ["Gerabah"],
  jumlahProduk: 3,
  tahunBerdiri: 2015,
  deskripsi: "Studio gerabah dan keramik tradisional khas Kampung Wisata Dinoyo Malang.",
  jamBuka: "09.00 - 17.00",
  status: "menunggu",
  foto: "https://blob.vercel-storage.com/toko/sampul.jpg",
  galeri: [],
  aktifPublik: false,
  akreditasi: false,
  diperbarui: new Date().toISOString(),
  ...overrides,
});

describe("Tahap 1 P0-2: Public visibility & accreditation gate for unverified shops", () => {
  it("tokoService.create forces aktifPublik=false and akreditasi=false unless status is terverifikasi", async () => {
    Object.defineProperty(prisma, "$transaction", {
      configurable: true,
      writable: true,
      value: async (work: (tx: unknown) => Promise<unknown>) => work({}),
    });
    const inserted: TokoInput[] = [];
    mock.method(tokoRepository, "insert", async (_db: unknown, _slug: string, data: TokoInput) => {
      inserted.push(data);
      return 1;
    });
    mock.method(auditRepository, "insert", async () => {});
    mock.method(tokoService, "findBySlug", async () => sampleTokoDto());

    await tokoService.create(fakeUser("admin"), {
      ...sampleTokoInput,
      status: "menunggu",
      aktifPublik: true,
      akreditasi: true,
    });
    assert.equal(inserted[0].status, "menunggu");
    assert.equal(inserted[0].aktifPublik, false);
    assert.equal(inserted[0].akreditasi, false);

    await tokoService.create(fakeUser("admin"), {
      ...sampleTokoInput,
      status: "terverifikasi",
      aktifPublik: true,
      akreditasi: true,
    });
    assert.equal(inserted[1].status, "terverifikasi");
    assert.equal(inserted[1].aktifPublik, true);
    assert.equal(inserted[1].akreditasi, true);
  });

  it("PUT /api/toko/:slug rejects aktifPublik=true with 422 when shop is unverified", async () => {
    loginAs(fakeUser("pengrajin"));
    Object.defineProperty(prisma, "$transaction", {
      configurable: true,
      writable: true,
      value: async (work: (tx: unknown) => Promise<unknown>) => work({}),
    });
    mock.method(tokoRepository, "lockBySlug", async () => ({
      id: 7,
      nama: "Studio Uji Dinoyo",
      foto: "/images/sampul-galeri.jpg",
      stempel: null,
      status: "menunggu" as const,
    }));
    const updateSpy = mock.method(tokoRepository, "update", async () => {});

    const res = await request(app).put("/api/toko/studio-uji-dinoyo").set(BEARER).send({ aktifPublik: true });
    assert.equal(res.status, 422);
    assert.match(res.body.message, /terverifikasi sebelum ditampilkan di direktori publik/i);
    assert.equal(updateSpy.mock.callCount(), 0);
  });

  it("downgrading status from terverifikasi to menunggu/nonaktif forces aktifPublik=false and akreditasi=false", async () => {
    Object.defineProperty(prisma, "$transaction", {
      configurable: true,
      writable: true,
      value: async (work: (tx: unknown) => Promise<unknown>) => work({}),
    });
    mock.method(tokoRepository, "lockBySlug", async () => ({
      id: 7,
      nama: "Studio Uji Dinoyo",
      foto: "/images/sampul-galeri.jpg",
      stempel: null,
      status: "terverifikasi" as const,
    }));
    let savedPatch: Partial<TokoInput> | undefined;
    mock.method(tokoRepository, "update", async (_db: unknown, _id: number, patch: Partial<TokoInput>) => {
      savedPatch = patch;
    });
    mock.method(auditRepository, "insert", async () => {});
    mock.method(tokoService, "findBySlug", async () => sampleTokoDto({ status: "menunggu", aktifPublik: false, akreditasi: false }));

    await tokoService.update(fakeUser("admin"), "studio-uji-dinoyo", { status: "menunggu" });
    assert.deepEqual(savedPatch, { status: "menunggu", aktifPublik: false, akreditasi: false });
  });

  it("masks unverified shops across toToko DTO, analytics whatsapp click, beranda, laporan, and laporanToko", async () => {
    const fakeDb = {
      toko: {
        findMany: async () => [
          {
            ...sampleTokoDto({ status: "menunggu", aktifPublik: true, akreditasi: true }),
            kategori: [{ kategori: "Gerabah" }],
            gambar: [],
            _count: { produk: 1 },
            badge: null,
            stempel: null,
            fotoKtp: null,
            diperbarui: new Date("2026-11-29T00:00:00Z"),
          },
        ],
      },
    };
    const [dto] = await tokoRepository.findMany(fakeDb as never, fakeUser("admin"));
    assert.equal(dto.aktifPublik, false);
    assert.equal(dto.akreditasi, false);

    let capturedWhere: Record<string, unknown> | undefined;
    Object.defineProperty(prisma, "toko", {
      configurable: true,
      writable: true,
      value: {
        findFirst: async (args: { where: Record<string, unknown> }) => {
          capturedWhere = args.where;
          return null;
        },
        findMany: async () => [
          { slug: "unverified-shop", nama: "Unverified", status: "menunggu", aktifPublik: true, lokasiGang: "Gg. IX No. 1" },
          { slug: "inactive-shop", nama: "Inactive", status: "nonaktif", aktifPublik: true, lokasiGang: "Gg. IX No. 2" },
        ],
      },
    });
    Object.defineProperty(prisma, "produk", {
      configurable: true,
      writable: true,
      value: { findMany: async () => [] },
    });
    Object.defineProperty(prisma, "akun", {
      configurable: true,
      writable: true,
      value: { groupBy: async () => [] },
    });
    Object.defineProperty(prisma, "auditLog", {
      configurable: true,
      writable: true,
      value: { findMany: async () => [] },
    });

    const waRes = await request(app).post("/api/analytics/whatsapp").send({ tokoSlug: "unverified-shop", sumber: "detail" });
    assert.equal(waRes.status, 404);
    assert.deepEqual(capturedWhere, { slug: "unverified-shop", aktifPublik: true, status: "terverifikasi" });

    const lap = await laporanService.ringkasan(30);
    assert.equal(lap.ringkasan.toko.aktifPublik, 0);
    assert.equal(lap.sebaranLorong[0].tokoAktif, 0);

    mock.method(tokoRepository, "findMany", async () => [
      sampleTokoDto({ status: "menunggu", aktifPublik: true, akreditasi: true }),
    ]);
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
    mock.method(auditRepository, "recentFor", async () => []);
    mock.method(auditRepository, "whatsappClicks", async () => []);
    Object.defineProperty(prisma, "user", {
      configurable: true,
      writable: true,
      value: { findUnique: async () => ({ akun: null }) },
    });

    const beranda = await berandaService.ringkasan(fakeUser("pengrajin"));
    assert.equal(beranda.toko[0].aktifPublik, false);
    assert.equal(beranda.toko[0].akreditasi, false);
    assert.equal(beranda.toko[0].kelengkapan.item.find((i) => i.label === "Tampil di direktori publik")?.ok, false);
    assert.equal(beranda.toko[0].tahapan.find((t) => t.label === "Akreditasi Kriya")?.status, "menunggu");
    assert.equal(beranda.toko[0].tahapan.find((t) => t.label === "Tampil Publik")?.status, "menunggu");

    const lapToko = await laporanTokoService.laporan(fakeUser("pengrajin"), 30);
    assert.equal(lapToko.ringkasan.toko.aktifPublik, 0);
    assert.equal(lapToko.perToko[0].aktifPublik, false);
  });
});

describe("Tahap 1 P0-1: Admin KTP endpoint on /api/akun/:id/foto-ktp & dashboard tokoMenunggu", () => {
  it("GET /api/akun/:id/foto-ktp enforces admin role, validates id, 404s when missing, and streams privately", async () => {
    loginAs(fakeUser("pengrajin"));
    assert.equal((await request(app).get("/api/akun/1/foto-ktp").set(BEARER)).status, 403);

    loginAs(fakeUser("admin"));
    assert.equal((await request(app).get("/api/akun/bukan-angka/foto-ktp").set(BEARER)).status, 400);

    const lookup = mock.method(akunService, "findFotoKtp", async (id: number) => (id === 1 ? "ktp/pendaftaran/1.png" : null));
    const read = mock.method(storage, "readPrivate", async (pathname: string) => {
      assert.equal(pathname, "ktp/pendaftaran/1.png");
      return { stream: Readable.toWeb(Readable.from([Buffer.from("ktp-bytes")])), blob: { contentType: "image/png" } } as never;
    });

    const missing = await request(app).get("/api/akun/99/foto-ktp").set(BEARER);
    assert.equal(missing.status, 404);
    assert.equal(read.mock.callCount(), 0);

    const ok = await request(app).get("/api/akun/1/foto-ktp").set(BEARER);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, Buffer.from("ktp-bytes"));
    assert.equal(ok.headers["cache-control"], "private, no-store");
    assert.equal(ok.headers["x-content-type-options"], "nosniff");
    assert.equal(lookup.mock.callCount(), 2);
    assert.equal(read.mock.callCount(), 1);
  });

  it("dashboardService.ringkasan includes verifikasi.tokoMenunggu", async () => {
    mock.method(tokoRepository, "ringkasan", async () => ({ total: 5, terverifikasi: 3, menunggu: 2, nonaktif: 0, katalogAktif: 10 }));
    mock.method(produkRepository, "ringkasan", async () => ({
      totalKoleksi: 10,
      pengrajin: 3,
      stokTersedia: 8,
      preOrder: 1,
      habis: 1,
      aktifPublik: 8,
    }));
    mock.method(produkRepository, "kategori", async () => [{ nama: "Gerabah", jumlah: 10 }]);
    mock.method(akunService, "ringkasan", async () => ({ total: 5, aktif: 3, menunggu: 2, sesiHariIni: 1, tokoAktif: 3, persenAktifPekan: 60 }));
    mock.method(pengajuanService, "findAll", async () => []);
    mock.method(auditRepository, "latest", async () => null);
    Object.defineProperty(prisma, "auditLog", {
      configurable: true,
      writable: true,
      value: { findMany: async () => [] },
    });

    const data = await dashboardService.ringkasan(fakeUser("admin"));
    assert.equal(data.verifikasi.tokoMenunggu, 2);
  });
});

describe("Tahap 1 P0-3: berandaService profile checklist reaches 100% without stempel", () => {
  it("excludes Stempel otentikasi kriya and computes 6/6 (100%) when real fields are complete", async () => {
    mock.method(tokoRepository, "findMany", async () => [
      sampleTokoDto({
        status: "terverifikasi",
        aktifPublik: true,
        stempel: undefined,
      }),
    ]);
    mock.method(produkRepository, "findMany", async () => []);
    mock.method(produkRepository, "ringkasan", async () => ({
      totalKoleksi: 3,
      pengrajin: 1,
      stokTersedia: 3,
      preOrder: 0,
      habis: 0,
      aktifPublik: 3,
    }));
    mock.method(produkRepository, "kategori", async () => []);
    mock.method(auditRepository, "recentFor", async () => []);
    mock.method(auditRepository, "whatsappClicks", async () => []);
    Object.defineProperty(prisma, "user", {
      configurable: true,
      writable: true,
      value: { findUnique: async () => ({ akun: null }) },
    });

    const summary = await berandaService.ringkasan(fakeUser("pengrajin"));
    const kelengkapan = summary.toko[0].kelengkapan;
    assert.equal(kelengkapan.item.some((entry) => /stempel/i.test(entry.label)), false);
    assert.equal(kelengkapan.total, 6);
    assert.equal(kelengkapan.selesai, 6);
    assert.equal(kelengkapan.persen, 100);
  });
});
