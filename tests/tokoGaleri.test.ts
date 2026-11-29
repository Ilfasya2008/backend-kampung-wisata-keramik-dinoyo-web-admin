import { BEARER, fakeUser, loginAs, PNG_1PX } from "./helpers";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { storage } from "../src/lib/storage";
import { auditRepository } from "../src/repositories/audit.repository";
import { gambarRepository } from "../src/repositories/gambar.repository";
import { tokoRepository } from "../src/repositories/toko.repository";
import { MAX_GALERI_TOKO, tokoService } from "../src/services/toko.service";
import type { Toko } from "../src/types";

const app = createApp();
const GALERI_URL = "https://abc123.public.blob.vercel-storage.com/toko/toko-uji/galeri-Xy12.png";

const originalTransaction = prisma.$transaction;
afterEach(() => {
  mock.restoreAll();
  prisma.$transaction = originalTransaction;
});

function fakeToko(galeriCount = 0): Toko {
  return {
    id: 7,
    slug: "toko-uji",
    nama: "Toko Uji",
    nib: "-",
    keterangan: "",
    pemilik: "Pengrajin Uji",
    whatsapp: "081234567890",
    lokasiGang: "Gang 11",
    wilayah: "Dinoyo",
    alamat: "",
    koordinat: "-7.9421, 112.6087",
    spesialisasi: "Vas & Guci",
    kategori: [],
    jumlahProduk: 0,
    tahunBerdiri: 2010,
    deskripsi: "",
    jamBuka: "08.00 - 17.00",
    status: "terverifikasi",
    foto: "/images/sampul-galeri.jpg",
    galeri: Array.from({ length: galeriCount }, (_, i) => ({
      id: i + 1,
      url: `https://abc123.public.blob.vercel-storage.com/toko/toko-uji/galeri-${i + 1}.png`,
    })),
    aktifPublik: true,
    akreditasi: false,
    diperbarui: new Date().toISOString(),
  };
}

describe("Galeri toko: POST & DELETE /api/toko/:slug/galeri", () => {
  it("tokoRepository.findMany memetakan gambar ke galeri tanpa membocorkan field gambar mentah", async () => {
    const db = {
      toko: {
        findMany: async () => [
          {
            id: 7,
            slug: "toko-uji",
            nama: "Toko Uji",
            kategori: [],
            gambar: [{ id: 12, url: GALERI_URL }],
            diperbarui: new Date(),
            badge: null,
            stempel: null,
            fotoKtp: null,
          },
        ],
      },
    } as never;
    const [toko] = await tokoRepository.findMany(db, fakeUser("admin"));
    assert.equal("gambar" in toko, false);
    assert.deepEqual(toko.galeri, [{ id: 12, url: GALERI_URL }]);
  });

  it("POST /api/toko/:slug/galeri mengunggah foto, mencatat ke tabel gambar + audit, dan mengembalikan 201", async () => {
    const user = fakeUser("pengrajin");
    loginAs(user);

    let call = 0;
    mock.method(tokoRepository, "findBySlug", async () => {
      call += 1;
      return call === 1 ? fakeToko(1) : { ...fakeToko(1), galeri: [...fakeToko(1).galeri, { id: 42, url: GALERI_URL }] };
    });
    prisma.$transaction = (async (work: (tx: unknown) => unknown) => work({})) as typeof prisma.$transaction;
    mock.method(tokoRepository, "lockBySlug", async () => ({ id: 7, nama: "Toko Uji", foto: "/images/sampul-galeri.jpg", stempel: null, status: "terverifikasi" as const }));
    mock.method(gambarRepository, "countGaleriByToko", async () => 1);
    const insertGambar = mock.method(gambarRepository, "insert", async () => 42);
    const insertAudit = mock.method(auditRepository, "insert", async () => undefined);
    const upload = mock.method(storage, "upload", async () => ({ url: GALERI_URL, pathname: "toko/toko-uji/galeri-Xy12.png" }));

    const res = await request(app).post("/api/toko/toko-uji/galeri").set(BEARER).set("Content-Type", "image/png").send(PNG_1PX);

    assert.equal(res.status, 201);
    assert.equal(res.body.message, "Foto galeri berhasil ditambahkan");
    assert.equal(res.body.data.galeri.length, 2);
    assert.equal(upload.mock.calls[0].arguments[0], "toko/toko-uji/galeri.png");
    assert.deepEqual(insertGambar.mock.calls[0].arguments[1], {
      url: GALERI_URL,
      pathname: "toko/toko-uji/galeri-Xy12.png",
      contentType: "image/png",
      ukuran: PNG_1PX.length,
      jenis: "toko_galeri",
      tokoId: 7,
      diunggahOleh: user.id,
    });
    assert.equal(insertAudit.mock.calls[0].arguments[1]?.aksi, "toko:galeri_add");
  });

  it("POST /api/toko/:slug/galeri menolak 422 saat sudah mencapai batas 10 foto (tanpa mengunggah ke Blob)", async () => {
    loginAs(fakeUser("pengrajin"));
    mock.method(tokoRepository, "findBySlug", async () => fakeToko(MAX_GALERI_TOKO));
    const upload = mock.method(storage, "upload", async () => {
      throw new Error("tidak boleh dipanggil");
    });

    const res = await request(app).post("/api/toko/toko-uji/galeri").set(BEARER).set("Content-Type", "image/png").send(PNG_1PX);

    assert.equal(res.status, 422);
    assert.equal(res.body.message, "Maksimal 10 foto galeri per toko.");
    assert.equal(upload.mock.callCount(), 0);
  });

  it("DELETE /api/toko/:slug/galeri/:gambarId menghapus baris gambar, mencatat audit, dan membersihkan Blob", async () => {
    loginAs(fakeUser("pengrajin"));
    prisma.$transaction = (async (work: (tx: unknown) => unknown) => work({})) as typeof prisma.$transaction;
    mock.method(tokoRepository, "lockBySlug", async () => ({ id: 7, nama: "Toko Uji", foto: "/images/sampul-galeri.jpg", stempel: null, status: "terverifikasi" as const }));
    mock.method(gambarRepository, "findGaleriById", async () => ({ id: 42, url: GALERI_URL }));
    const removeById = mock.method(gambarRepository, "removeById", async () => undefined);
    const insertAudit = mock.method(auditRepository, "insert", async () => undefined);
    const removeBlob = mock.method(storage, "remove", async () => undefined);
    mock.method(tokoRepository, "findBySlug", async () => fakeToko(0));

    const res = await request(app).delete("/api/toko/toko-uji/galeri/42").set(BEARER);

    assert.equal(res.status, 200);
    assert.equal(res.body.message, "Foto galeri berhasil dihapus");
    assert.equal(removeById.mock.calls[0].arguments[1], 42);
    assert.equal(insertAudit.mock.calls[0].arguments[1]?.aksi, "toko:galeri_delete");
    assert.equal(insertAudit.mock.calls[0].arguments[1]?.detail, "Foto galeri #42");
    assert.equal(removeBlob.mock.calls[0].arguments[0], GALERI_URL);
  });

  it("DELETE /api/toko/:slug/galeri/:gambarId mengembalikan 404 saat toko bukan milik pengguna atau foto tidak ditemukan", async () => {
    loginAs(fakeUser("pengrajin"));
    prisma.$transaction = (async (work: (tx: unknown) => unknown) => work({})) as typeof prisma.$transaction;

    // 1. Toko tidak dimiliki / tidak ditemukan
    mock.method(tokoRepository, "lockBySlug", async () => undefined);
    const notOwned = await request(app).delete("/api/toko/toko-lain/galeri/42").set(BEARER);
    assert.equal(notOwned.status, 404);

    // 2. Toko dimiliki, tetapi gambarId tidak ada di toko tersebut
    mock.restoreAll();
    loginAs(fakeUser("pengrajin"));
    prisma.$transaction = (async (work: (tx: unknown) => unknown) => work({})) as typeof prisma.$transaction;
    mock.method(tokoRepository, "lockBySlug", async () => ({ id: 7, nama: "Toko Uji", foto: "/images/sampul-galeri.jpg", stempel: null, status: "terverifikasi" as const }));
    mock.method(gambarRepository, "findGaleriById", async () => null);
    const removeBlob = mock.method(storage, "remove", async () => undefined);

    const notFoundImg = await request(app).delete("/api/toko/toko-uji/galeri/999").set(BEARER);
    assert.equal(notFoundImg.status, 404);
    assert.equal(notFoundImg.body.message, "Foto galeri tidak ditemukan");
    assert.equal(removeBlob.mock.callCount(), 0);
  });

  it("kompensasi addGaleri menghapus Blob saat transaksi gagal & tokoService.remove ikut membersihkan galeri", async () => {
    prisma.$transaction = (async (work: (tx: unknown) => unknown) => work({})) as typeof prisma.$transaction;
    mock.method(tokoRepository, "findBySlug", async () => fakeToko(9));
    mock.method(storage, "upload", async () => ({ url: GALERI_URL, pathname: "toko/toko-uji/galeri-Xy12.png" }));
    mock.method(tokoRepository, "lockBySlug", async () => ({ id: 7, nama: "Toko Uji", foto: "/images/sampul-galeri.jpg", stempel: null, status: "terverifikasi" as const }));
    mock.method(gambarRepository, "countGaleriByToko", async () => MAX_GALERI_TOKO);
    const removeBlob = mock.method(storage, "remove", async () => undefined);

    await assert.rejects(
      tokoService.addGaleri(fakeUser("pengrajin"), "toko-uji", { buffer: PNG_1PX, contentType: "image/png", size: PNG_1PX.length }),
      { status: 422 },
    );
    assert.deepEqual(
      removeBlob.mock.calls.map((c) => c.arguments[0]),
      [GALERI_URL],
    );

    mock.restoreAll();
    prisma.$transaction = (async (work: (tx: unknown) => unknown) => work({})) as typeof prisma.$transaction;
    mock.method(tokoRepository, "lockBySlug", async () => ({ id: 7, nama: "Toko Uji", foto: "/images/sampul.jpg", stempel: null, status: "terverifikasi" as const }));
    mock.method(gambarRepository, "findGaleriUrlsByToko", async () => [GALERI_URL]);
    mock.method(tokoRepository, "remove", async () => undefined);
    mock.method(auditRepository, "insert", async () => undefined);
    const removeAll = mock.method(storage, "remove", async () => undefined);

    await tokoService.remove(fakeUser("admin"), "toko-uji");
    assert.deepEqual(
      removeAll.mock.calls.map((c) => c.arguments[0]),
      ["/images/sampul.jpg", null, GALERI_URL],
    );
  });
});
