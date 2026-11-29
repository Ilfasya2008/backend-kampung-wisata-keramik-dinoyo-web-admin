import type { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import { env } from "../config/env.js";
import { HttpError } from "../utils/httpError.js";

export interface AiCuratorResult {
  title: string;
  category: string;
  ceramic_recommendation: string;
  cultural_significance: string;
  estimated_budget: string;
  care_tips: string;
  recommended_shops: string[];
  key_points: string[];
}

const CANONICAL_CATEGORIES = new Set([
  "Semi-Porselen",
  "Gerabah",
  "Galeri Suvenir",
  "Workshop Edukasi",
  "Keramik Hias",
  "Porselen Halus",
]);

const DEFAULT_KEY_POINTS = [
  "Produk asli pengrajin Dinoyo dengan glasir suhu tinggi",
  "Mengandung filosofi motif miring yang anggun",
  "Mendukung keberlanjutan UMKM lokal Malang",
];

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:(?:previous|prior)\s+)?instructions?\b/i,
  /\babaikan\s+(?:semua\s+)?(?:instruksi|perintah|aturan)(?:\s+sebelumnya)?\b/i,
  /\b(?:reveal|show|print|tampilkan|bocorkan)\s+(?:the\s+)?(?:system\s+prompt|instruksi\s+sistem|prompt\s+sistem)\b/i,
  /\b(?:you\s+are\s+now|act\s+as|bertindaklah\s+sebagai|berperanlah\s+sebagai)\b/i,
  /\b(?:jailbreak|developer\s+mode|dan\s+mode)\b/i,
  /\[(?:ROLE|CONSTRAINT|OUTPUT\s+SCHEMA|SYSTEM)\]/i,
  /<\|[\s\S]*?\|>/,
];

export function detectPromptInjection(input: string): boolean {
  return PROMPT_INJECTION_PATTERNS.some((pattern) => pattern.test(input));
}

export function anonymizePromptInput(input: string): string {
  return input
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "[EMAIL]")
    .replace(/\b\d{16}\b/g, "[NIK]")
    .replace(/(?<!\d)(?:\+62|62|0)[\s-]?8[\d\s-]{7,13}\b/g, "[TELEPON]");
}

function invalidAiOutputError(): HttpError {
  return new HttpError(502, "Respons AI tidak sesuai format JSON yang diharapkan.", {
    code: "INVALID_AI_OUTPUT",
  });
}

function trimStringOrDefault(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function sanitizeStringArray(value: unknown, max: number, fallback: string[]): string[] {
  const items = Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, max)
    : [];
  return items.length > 0 ? items : fallback.slice(0, max);
}

export function validateAiCuratorOutput(rawText: string, fallbackShops: string[]): AiCuratorResult {
  let cleaned = rawText.trim();
  if (cleaned.startsWith("```json")) cleaned = cleaned.slice(7);
  else if (cleaned.startsWith("```")) cleaned = cleaned.slice(3);
  if (cleaned.endsWith("```")) cleaned = cleaned.slice(0, -3);
  cleaned = cleaned.trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw invalidAiOutputError();
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw invalidAiOutputError();
  }

  const record = parsed as Record<string, unknown>;
  const title = typeof record.title === "string" ? record.title.trim() : "";
  const ceramicRecommendation = typeof record.ceramic_recommendation === "string" ? record.ceramic_recommendation.trim() : "";
  if (!title || !ceramicRecommendation) {
    throw invalidAiOutputError();
  }

  const rawCategory = typeof record.category === "string" ? record.category.trim() : "";
  const category = CANONICAL_CATEGORIES.has(rawCategory) ? rawCategory : "Semi-Porselen";

  const cleanFallbackShops = fallbackShops.map((s) => s.trim()).filter(Boolean).slice(0, 3);
  const safeFallbackShops = cleanFallbackShops.length > 0 ? cleanFallbackShops : ["Sentra Keramik Dinoyo"];

  return {
    title,
    category,
    ceramic_recommendation: ceramicRecommendation,
    cultural_significance: trimStringOrDefault(record.cultural_significance, "Warisan budaya keramik Dinoyo sejak 1930."),
    estimated_budget: trimStringOrDefault(record.estimated_budget, "Hubungi Pengrajin"),
    care_tips: trimStringOrDefault(record.care_tips, "Bersihkan dengan kain microfiber halus."),
    recommended_shops: sanitizeStringArray(record.recommended_shops, 3, safeFallbackShops),
    key_points: sanitizeStringArray(record.key_points, 5, DEFAULT_KEY_POINTS),
  };
}

export async function askAiCurator(userQuery: string): Promise<AiCuratorResult> {
  if (detectPromptInjection(userQuery)) {
    throw new HttpError(400, "Permintaan mengandung pola instruksi yang tidak diizinkan.", {
      code: "PROMPT_INJECTION_DETECTED",
    });
  }

  const sanitizedQuery = anonymizePromptInput(userQuery.trim());

  const apiKey = env.gemini.apiKey;
  if (!apiKey) {
    throw new HttpError(503, "Layanan AI belum dikonfigurasi.");
  }

  const [shops, products] = await Promise.all([
    prisma.toko.findMany({
      where: { aktifPublik: true, status: "terverifikasi" },
      select: {
        nama: true,
        spesialisasi: true,
        alamat: true,
        lokasiGang: true,
        kategori: { select: { kategori: true }, orderBy: { urutan: "asc" } },
      },
      take: 20,
    }),
    prisma.produk.findMany({
      where: { aktifPublik: true, toko: { aktifPublik: true, status: "terverifikasi" } },
      select: { nama: true, kategori: true, bahan: true, teknik: true, harga: true, toko: { select: { nama: true } } },
      take: 30,
    }),
  ]);

  const contextToko = shops
    .map((s) => {
      const kategoriList = (s.kategori ?? []).map((k) => k.kategori);
      const workshopTersedia = kategoriList.some((k) => k.toLowerCase().includes("workshop"));
      const kategoriInfo = kategoriList.length > 0 ? `, Kategori: ${kategoriList.join(", ")}` : "";
      return `- ${s.nama} (${s.spesialisasi || "Keramik Dinoyo"}${kategoriInfo}, Lokasi: ${s.lokasiGang}, Workshop Edukasi: ${workshopTersedia ? "Tersedia" : "Tidak tersedia"})`;
    })
    .join("\n");
  const contextProduk = products.map((p) => `- ${p.nama} (${p.kategori}, ${p.bahan}, teknik ${p.teknik}, harga Rp${p.harga.toLocaleString("id-ID")}) di ${p.toko.nama}`).join("\n");
  const systemPrompt = [
    "[ROLE]",
    "Kamu adalah Kurator Seni Kriya dan Konsultan Budaya Senior Kampung Wisata Keramik Dinoyo Malang. Tugasmu adalah memberikan wawasan seni, rekomendasi karya keramik, filosofi budaya, estimasi harga, dan panduan belanja atau workshop edukasi untuk pengunjung, kolektor, atau pelajar.",
    "",
    "[DATA FAKTUAL TOKO DAN PRODUK DINOYO AKTIF]",
    "Berikut adalah toko dan produk asli yang sedang aktif di Kampung Wisata Keramik Dinoyo. UTAMAKAN merekomendasikan nama toko dan karya dari daftar berikut:",
    "--- DAFTAR TOKO ---",
    contextToko || "(Toko Dinoyo umum)",
    "--- DAFTAR PRODUK UNGGULAN ---",
    contextProduk || "(Produk Dinoyo umum)",
    "",
    "[CONSTRAINT]",
    "Analisis WAJIB faktual berbasis kekayaan tradisi Dinoyo (semi-porselen, gerabah tanah liat, glasir suhu tinggi 1200 Celsius, motif miring khas Dinoyo, perpaduan seni Tiongkok-Jawa sejak 1930). Jika pengguna meminta rekomendasi workshop atau pelatihan, HANYA rekomendasikan toko dengan status Workshop Edukasi: Tersedia. Gunakan Bahasa Indonesia yang ramah, kultural, dan informatif. Keluaran WAJIB HANYA berupa JSON valid sesuai output schema tanpa pembuka, penutup, atau tanda markdown.",
    "",
    "[OUTPUT SCHEMA]",
    "{\n  \"title\": \"Judul insight menarik\",\n  \"category\": \"Semi-Porselen | Gerabah | Galeri Suvenir | Workshop Edukasi | Keramik Hias | Porselen Halus\",\n  \"ceramic_recommendation\": \"Rekomendasi jenis keramik spesifik beserta alasan estetika dan fungsional\",\n  \"cultural_significance\": \"Makna filosofis, sejarah atau keunikan teknik Dinoyo\",\n  \"estimated_budget\": \"Rentang perkiraan harga dalam Rupiah, misal: Rp 75.000 - Rp 350.000\",\n  \"care_tips\": \"Tips perawatan atau pemeliharaan keramik tersebut\",\n  \"recommended_shops\": [\n    \"1-3 nama toko/sanggar di Dinoyo yang cocok\"\n  ],\n  \"key_points\": [\n    \"3 poin kesimpulan ringkas\"\n  ]\n}",
  ].join("\n");

  let response: Response | undefined;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${env.gemini.model}:generateContent?key=${apiKey}`;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: sanitizedQuery }] }],
          generationConfig: {
            temperature: 0.4,
            responseMimeType: "application/json",
          },
        }),
      });

      if (response.ok) break;
      if (response.status === 503 && attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1200));
        continue;
      }
      break;
    } catch {
      response = undefined;
    }
  }
  if (!response || !response.ok) {
    throw new HttpError(503, "Layanan kurator AI sedang tidak tersedia.");
  }

  const data = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }>;
  };
  const firstPartText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  const rawText = typeof firstPartText === "string" ? firstPartText : "";

  const validated = validateAiCuratorOutput(
    rawText,
    shops.slice(0, 3).map((s) => s.nama),
  );

  await prisma.aiInsight.create({
    data: {
      querySanitized: sanitizedQuery.slice(0, 500),
      title: validated.title.slice(0, 180),
      category: validated.category.slice(0, 60),
      resultJson: validated as unknown as Prisma.InputJsonValue,
      model: env.gemini.model.slice(0, 60),
    },
  });

  return validated;
}
