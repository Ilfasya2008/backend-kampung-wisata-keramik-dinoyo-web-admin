import { BEARER, fakeUser, loginAs } from "./helpers";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/lib/prisma";

const app = createApp();

const originalToko = prisma.toko;
const originalProduk = prisma.produk;
const originalAkun = prisma.akun;
const originalAuditLog = prisma.auditLog;

afterEach(() => {
  mock.restoreAll();
  Object.defineProperty(prisma, "toko", { value: originalToko, configurable: true, writable: true });
  Object.defineProperty(prisma, "produk", { value: originalProduk, configurable: true, writable: true });
  Object.defineProperty(prisma, "akun", { value: originalAkun, configurable: true, writable: true });
  Object.defineProperty(prisma, "auditLog", { value: originalAuditLog, configurable: true, writable: true });
});

function mockLiveDatabase(clicks: { target: string; createdAt: Date }[]) {
  Object.defineProperty(prisma, "toko", {
    configurable: true,
    writable: true,
    value: {
      findMany: async () => [
        { slug: "sari-asih", nama: "Keramik Sari Asih", status: "terverifikasi", aktifPublik: true, lokasiGang: "Gg. IX No. 12" },
        { slug: "cahaya-dinoyo", nama: "Cahaya Dinoyo", status: "terverifikasi", aktifPublik: true, lokasiGang: "Gg. IX No. 44" },
        { slug: "mbah-karto", nama: "Sanggar Mbah Karto", status: "menunggu", aktifPublik: false, lokasiGang: "-" },
        { slug: "lumbung-tani", nama: "Lumbung Tani", status: "nonaktif", aktifPublik: false, lokasiGang: "Gg. X No. 22" },
      ],
    },
  });
  Object.defineProperty(prisma, "produk", {
    configurable: true,
    writable: true,
    value: {
      findMany: async () => [
        { kategori: "Vas & Guci", status: "tersedia", aktifPublik: true },
        { kategori: "Vas & Guci", status: "preorder", aktifPublik: true },
        { kategori: "Vas & Guci", status: "habis", aktifPublik: false },
        { kategori: "Cangkir", status: "tersedia", aktifPublik: true },
      ],
    },
  });
  Object.defineProperty(prisma, "akun", {
    configurable: true,
    writable: true,
    value: {
      groupBy: async () => [
        { status: "aktif", _count: 5 },
        { status: "menunggu", _count: 2 },
        { status: "ditangguhkan", _count: 1 },
      ],
    },
  });
  Object.defineProperty(prisma, "auditLog", {
    configurable: true,
    writable: true,
    value: {
      findMany: async () => clicks,
    },
  });
}

describe("GET /api/laporan (live Prisma analytics)", () => {
  it("returns live 30-day catalog & WhatsApp metrics with zero dummy data", async () => {
    loginAs(fakeUser("admin"));
    const wibFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" });
    const todayWibStart = new Date(`${wibFmt.format(new Date())}T00:00:00+07:00`);
    const prevWindowClick = new Date(todayWibStart.getTime() - 35 * 86_400_000);
    const recentClick1 = new Date(todayWibStart.getTime() + 30 * 60_000);
    const recentClick2 = new Date(todayWibStart.getTime() + 60 * 60_000);
    const recentClick3 = new Date(todayWibStart.getTime() - 2 * 86_400_000 + 60_000);

    mockLiveDatabase([
      { target: "sari-asih", createdAt: prevWindowClick },
      { target: "sari-asih", createdAt: recentClick3 },
      { target: "sari-asih", createdAt: recentClick1 },
      { target: "cahaya-dinoyo", createdAt: recentClick2 },
    ]);

    const res = await request(app).get("/api/laporan").set(BEARER);
    assert.equal(res.status, 200);
    const { data } = res.body;

    assert.equal(data.periode, 30);
    assert.equal(data.periodeLabel, "30 hari terakhir");
    assert.match(data.diperbaruiPada, /WIB$/);

    assert.deepEqual(data.ringkasan.toko, { total: 4, terverifikasi: 2, menunggu: 1, aktifPublik: 2 });
    assert.deepEqual(data.ringkasan.produk, { total: 4, tersedia: 2, preorder: 1, habis: 1, aktifPublik: 3 });
    assert.deepEqual(data.ringkasan.pengrajin, { total: 8, aktif: 5, menunggu: 2, ditangguhkan: 1 });
    assert.deepEqual(data.ringkasan.whatsapp, {
      totalKlik: 3,
      periodeSebelumnya: 1,
      pertumbuhan: 200,
      rataHarian: 0.1,
    });

    assert.equal(data.trenWhatsapp.length, 6);
    assert.equal(
      data.trenWhatsapp.reduce((sum: number, b: { klik: number }) => sum + b.klik, 0),
      3,
    );

    assert.deepEqual(data.sebaranLorong, [
      { nama: "Gang IX", jumlahToko: 2, tokoAktif: 2, persen: 50 },
      { nama: "Gang X", jumlahToko: 1, tokoAktif: 0, persen: 25 },
      { nama: "Lokasi belum diisi", jumlahToko: 1, tokoAktif: 0, persen: 25 },
    ]);
    assert.deepEqual(data.sebaranKategori, [
      { nama: "Vas & Guci", jumlahProduk: 3, persen: 75 },
      { nama: "Cangkir", jumlahProduk: 1, persen: 25 },
    ]);
    assert.deepEqual(data.topTokoWhatsapp, [
      { slug: "sari-asih", nama: "Keramik Sari Asih", lokasiGang: "Gg. IX No. 12", klik: 2 },
      { slug: "cahaya-dinoyo", nama: "Cahaya Dinoyo", lokasiGang: "Gg. IX No. 44", klik: 1 },
    ]);

    const raw = JSON.stringify(res.body);
    assert.ok(!raw.includes("Oktober 2024"));
    assert.ok(!raw.includes("3420"));
  });

  it("supports ?periode=7 daily buckets, null growth when previousClicksCount=0, and /:bagian lookup/404", async () => {
    loginAs(fakeUser("admin"));
    const wibFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" });
    const todayWibStart = new Date(`${wibFmt.format(new Date())}T00:00:00+07:00`);
    mockLiveDatabase([{ target: "sari-asih", createdAt: new Date(todayWibStart.getTime() + 15 * 60_000) }]);

    const res7 = await request(app).get("/api/laporan?periode=7").set(BEARER);
    assert.equal(res7.status, 200);
    assert.equal(res7.body.data.periode, 7);
    assert.equal(res7.body.data.trenWhatsapp.length, 7);
    assert.equal(res7.body.data.trenWhatsapp[6].klik, 1);
    assert.equal(res7.body.data.ringkasan.whatsapp.pertumbuhan, null);

    const sub = await request(app).get("/api/laporan/sebaranKategori?periode=7").set(BEARER);
    assert.equal(sub.status, 200);
    assert.equal(sub.body.meta.bagian, "sebaranKategori");
    assert.equal(sub.body.data.length, 2);

    const missing = await request(app).get("/api/laporan/reservasi").set(BEARER);
    assert.equal(missing.status, 404);
    assert.ok(Array.isArray(missing.body.error.details.tersedia));
    assert.ok(missing.body.error.details.tersedia.includes("trenWhatsapp"));
  });
});
