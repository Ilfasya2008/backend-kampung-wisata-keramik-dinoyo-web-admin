import "./helpers";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/lib/prisma";

const app = createApp();
const origin = env.clientOrigins[0] ?? "http://localhost:3000";

// Prisma Client memakai Proxy sehingga delegate model tidak bisa di-mock lewat mock.method.
const originalToko = prisma.toko;
const originalProduk = prisma.produk;
const originalPublicAssetUrl = env.publicAssetUrl;
afterEach(() => {
  Object.defineProperty(prisma, "toko", { value: originalToko, configurable: true, writable: true });
  Object.defineProperty(prisma, "produk", { value: originalProduk, configurable: true, writable: true });
  env.publicAssetUrl = originalPublicAssetUrl;
});

describe("GET /api/public/shops", () => {
  it("returns full public shop fields, resolves relative photo URLs, and never leaks nik or fotoKtp", async () => {
    let capturedSelect: Record<string, unknown> | undefined;

    Object.defineProperty(prisma, "toko", {
      configurable: true,
      writable: true,
      value: {
        findMany: async (args: { select?: Record<string, unknown> }) => {
          capturedSelect = args.select;
          return [
            {
              slug: "kriya-dinoyo",
              nama: "Kriya Dinoyo",
              alamat: "Jl. MT Haryono Gg. 11 No. 4",
              lokasiGang: "Gang 11",
              wilayah: "Dinoyo, Lowokwaru",
              koordinat: "-7.9438, 112.6085",
              foto: "/images/toko/kriya-dinoyo.jpg",
              deskripsi: "Studio keramik putar tangan sejak generasi kedua.",
              jamBuka: "08.00 - 17.00 WIB",
              tahunBerdiri: 1998,
              whatsapp: "081233419901",
              spesialisasi: "Vas & Guci",
              kategori: [{ kategori: "Vas & Pot" }, { kategori: "Peralatan Makan" }],
              gambar: [
                { url: "/images/toko/galeri-1.jpg" },
                { url: "https://cdn.example.com/galeri-2.webp" },
              ],
              nik: "3573010101800001",
              fotoKtp: "private/kriya-dinoyo/ktp.png",
              nib: "1234567890",
            },
            {
              slug: "studio-tanah",
              nama: "Studio Tanah",
              alamat: "Jl. MT Haryono Gg. 9",
              lokasiGang: "Gang 9",
              wilayah: "Dinoyo",
              koordinat: "bukan-koordinat",
              foto: "https://cdn.example.com/studio-tanah.webp",
              deskripsi: "Kriya kontemporer.",
              jamBuka: "09.00 - 16.00 WIB",
              tahunBerdiri: 2015,
              whatsapp: "628123456789",
              spesialisasi: "Tableware",
              kategori: [],
            },
          ];
        },
      },
    });

    const res = await request(app).get("/api/public/shops");
    assert.equal(res.status, 200);
    assert.ok(capturedSelect);
    assert.equal("nik" in capturedSelect, false);
    assert.equal("fotoKtp" in capturedSelect, false);
    assert.equal("nib" in capturedSelect, false);

    assert.equal(res.body.length, 2);
    assert.deepEqual(res.body[0], {
      slug: "kriya-dinoyo",
      nama: "Kriya Dinoyo",
      alamat: "Jl. MT Haryono Gg. 11 No. 4",
      lokasiGang: "Gang 11",
      wilayah: "Dinoyo, Lowokwaru",
      koordinat: { latitude: -7.9438, longitude: 112.6085 },
      foto: `${origin}/images/toko/kriya-dinoyo.jpg`,
      galeri: [`${origin}/images/toko/galeri-1.jpg`, "https://cdn.example.com/galeri-2.webp"],
      deskripsi: "Studio keramik putar tangan sejak generasi kedua.",
      jamBuka: "08.00 - 17.00 WIB",
      tahunBerdiri: 1998,
      whatsapp: "081233419901",
      spesialisasi: "Vas & Guci",
      kategori: ["Vas & Pot", "Peralatan Makan"],
    });
    assert.equal("nik" in res.body[0], false);
    assert.equal("fotoKtp" in res.body[0], false);
    assert.equal("nib" in res.body[0], false);

    assert.equal(res.body[1].foto, "https://cdn.example.com/studio-tanah.webp");
    assert.deepEqual(res.body[1].galeri, []);
    assert.equal(res.body[1].koordinat, null);
    assert.deepEqual(res.body[1].kategori, []);
  });

  it("resolves relative product photo paths in GET /api/public/shops/:slug/products", async () => {
    Object.defineProperty(prisma, "toko", {
      configurable: true,
      writable: true,
      value: {
        findFirst: async () => ({ id: 1 }),
      },
    });
    Object.defineProperty(prisma, "produk", {
      configurable: true,
      writable: true,
      value: {
        findMany: async () => [
          {
            id: 10,
            nama: "Vas Terakota",
            teknik: "Putar Tangan",
            foto: "/images/produk/vas.jpg",
            kategori: "Vas & Pot",
            bahan: "Tanah Liat",
            harga: 125000,
            stokLabel: "Tersedia",
          },
          {
            id: 11,
            nama: "Cangkir Glasir",
            teknik: "Cetak Tuang",
            foto: "",
            kategori: "Peralatan Makan",
            bahan: "Stoneware",
            harga: 65000,
            stokLabel: "Preorder",
          },
        ],
      },
    });

    const res = await request(app).get("/api/public/shops/kriya-dinoyo/products");
    assert.equal(res.status, 200);
    assert.equal(res.body[0].foto, `${origin}/images/produk/vas.jpg`);
    assert.equal(res.body[1].foto, "");
  });

  it("normalizes legacy shop categories with deduplication and prefixes relative URLs with env.publicAssetUrl", async () => {
    env.publicAssetUrl = "https://cdn.dinoyo.id";
    Object.defineProperty(prisma, "toko", {
      configurable: true,
      writable: true,
      value: {
        findMany: async () => [
          {
            slug: "sanggar-warisan",
            nama: "Sanggar Warisan",
            alamat: "Gg. X No. 5",
            lokasiGang: "Gg. X",
            wilayah: "Dinoyo",
            koordinat: "-7.9430, 112.6080",
            foto: "/images/toko-sanggar.jpg",
            deskripsi: "Sanggar edukasi gerabah.",
            jamBuka: "09.00 - 16.00",
            tahunBerdiri: 1990,
            whatsapp: "6287890114322",
            spesialisasi: "Gerabah Alami",
            kategori: [
              { kategori: "Gerabah Alami" },
              { kategori: "Gerabah" },
              { kategori: "Guci & Hiasan" },
              { kategori: "Tableware Kafe" },
              { kategori: "Edukasi Workshop" },
            ],
            gambar: [{ url: "/images/galeri-1.jpg" }],
          },
        ],
      },
    });

    const res = await request(app).get("/api/public/shops");
    assert.equal(res.status, 200);
    assert.equal(res.body[0].foto, "https://cdn.dinoyo.id/images/toko-sanggar.jpg");
    assert.deepEqual(res.body[0].galeri, ["https://cdn.dinoyo.id/images/galeri-1.jpg"]);
    assert.equal(res.body[0].spesialisasi, "Gerabah");
    assert.deepEqual(res.body[0].kategori, ["Gerabah", "Keramik Hias", "Porselen Halus", "Workshop Edukasi"]);
  });
});
