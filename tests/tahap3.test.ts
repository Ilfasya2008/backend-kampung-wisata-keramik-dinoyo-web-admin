import "./helpers";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import request from "supertest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/lib/prisma";
import { askAiCurator } from "../src/services/aiCurator.service";

const app = createApp();
const originalToko = prisma.toko;
const originalProduk = prisma.produk;
const originalAiInsight = prisma.aiInsight;
const originalPublicAssetUrl = env.publicAssetUrl;
const originalEnvPublicAssetUrl = process.env.PUBLIC_ASSET_URL;
const originalGeminiKey = env.gemini.apiKey;

afterEach(() => {
  mock.restoreAll();
  Object.defineProperty(prisma, "toko", { value: originalToko, configurable: true, writable: true });
  Object.defineProperty(prisma, "produk", { value: originalProduk, configurable: true, writable: true });
  Object.defineProperty(prisma, "aiInsight", { value: originalAiInsight, configurable: true, writable: true });
  env.publicAssetUrl = originalPublicAssetUrl;
  if (originalEnvPublicAssetUrl === undefined) {
    delete process.env.PUBLIC_ASSET_URL;
  } else {
    process.env.PUBLIC_ASSET_URL = originalEnvPublicAssetUrl;
  }
  env.gemini.apiKey = originalGeminiKey;
});

describe("Tahap 3 Backend: Public API & AI Kurator fixes", () => {
  it("GET /api/public/shops/:slug/products returns 404 for unknown or inactive shop slug", async () => {
    Object.defineProperty(prisma, "toko", {
      configurable: true,
      writable: true,
      value: {
        findFirst: async () => null,
      },
    });

    const res = await request(app).get("/api/public/shops/slug-tidak-ada/products");
    assert.equal(res.status, 404);
    assert.match(String(res.body.error?.message ?? res.body.message ?? ""), /Toko tidak ditemukan/i);
  });

  it("GET /api/public/shops/:slug/products rewrites dev localhost:3000 asset host to request Host while preserving https URLs", async () => {
    delete process.env.PUBLIC_ASSET_URL;
    env.publicAssetUrl = "http://localhost:3000";

    Object.defineProperty(prisma, "toko", {
      configurable: true,
      writable: true,
      value: {
        findFirst: async () => ({ id: 7 }),
      },
    });
    Object.defineProperty(prisma, "produk", {
      configurable: true,
      writable: true,
      value: {
        findMany: async () => [
          {
            id: 101,
            nama: "Set Cangkir Kopi",
            teknik: "Putar Tangan",
            foto: "/images/produk/cangkir.jpg",
            kategori: "Tableware & Cangkir",
            bahan: "Porselen",
            harga: 95000,
            stokLabel: "Tersedia",
          },
          {
            id: 102,
            nama: "Tungku Aromaterapi",
            teknik: "Cetak Tuang",
            foto: "https://cdn.example.com/aromaterapi.webp",
            kategori: "Aromaterapi",
            bahan: "Stoneware",
            harga: 110000,
            stokLabel: "Tersedia",
          },
        ],
      },
    });

    const res = await request(app)
      .get("/api/public/shops/kriya-dinoyo/products")
      .set("Host", "10.0.2.2:4000");

    assert.equal(res.status, 200);
    assert.equal(res.body.length, 2);
    assert.equal(res.body[0].foto, "http://10.0.2.2:3000/images/produk/cangkir.jpg");
    assert.equal(res.body[0].kategori, "Porselen Halus");
    assert.equal(res.body[1].foto, "https://cdn.example.com/aromaterapi.webp");
    assert.equal(res.body[1].kategori, "Keramik Hias");
  });

  it("askAiCurator passes Workshop Edukasi availability and Keramik Hias category to Gemini systemInstruction", async () => {
    env.gemini.apiKey = "test-gemini-key";

    Object.defineProperty(prisma, "toko", {
      configurable: true,
      writable: true,
      value: {
        findMany: async () => [
          {
            nama: "Sanggar Edukasi Dinoyo",
            spesialisasi: "Workshop Edukasi",
            alamat: "Jl. MT Haryono IX No. 10",
            lokasiGang: "Gang IX",
            kategori: [{ kategori: "Semi-Porselen" }, { kategori: "Workshop Edukasi" }],
          },
          {
            nama: "Galeri Murni",
            spesialisasi: "Keramik Hias",
            alamat: "Jl. MT Haryono XI No. 2",
            lokasiGang: "Gang XI",
            kategori: [{ kategori: "Keramik Hias" }],
          },
        ],
      },
    });
    Object.defineProperty(prisma, "produk", {
      configurable: true,
      writable: true,
      value: {
        findMany: async () => [],
      },
    });
    Object.defineProperty(prisma, "aiInsight", {
      configurable: true,
      writable: true,
      value: {
        create: async (args: Record<string, unknown>) => args,
      },
    });

    let capturedSystemPrompt = "";
    mock.method(globalThis, "fetch", async (_input: string | URL | Request, init?: RequestInit) => {
      const parsedBody = JSON.parse(String(init?.body ?? "{}"));
      capturedSystemPrompt = parsedBody.systemInstruction?.parts?.[0]?.text ?? "";
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: "Paket Workshop Sekolah",
                      category: "Workshop Edukasi",
                      ceramic_recommendation: "Sesi putar tangan gerabah",
                      cultural_significance: "Tradisi Dinoyo sejak 1930",
                      estimated_budget: "Rp 50.000 - Rp 100.000",
                      care_tips: "Simpan di tempat kering",
                      recommended_shops: ["Sanggar Edukasi Dinoyo"],
                      key_points: ["Pendampingan pengrajin", "Bahan siap pakai", "Karya dibawa pulang"],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await askAiCurator("Rekomendasi tempat workshop untuk siswa SMP");
    assert.equal(result.category, "Workshop Edukasi");
    assert.deepEqual(result.recommended_shops, ["Sanggar Edukasi Dinoyo"]);
    assert.match(capturedSystemPrompt, /Sanggar Edukasi Dinoyo[^\n]*Workshop Edukasi: Tersedia/);
    assert.match(capturedSystemPrompt, /Galeri Murni[^\n]*Workshop Edukasi: Tidak tersedia/);
    assert.match(capturedSystemPrompt, /HANYA rekomendasikan toko dengan status Workshop Edukasi: Tersedia/);
    assert.match(capturedSystemPrompt, /Keramik Hias/);
  });
});
