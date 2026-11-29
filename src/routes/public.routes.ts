import { env } from "../config/env.js";
import { aiCuratorLimiter } from "../middleware/rateLimiter.js";
import { askAiCurator } from "../services/aiCurator.service.js";
import { Router, type Request } from "express";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../utils/httpError.js";

const router = Router();
const publicShopSelect = {
  slug: true,
  nama: true,
  alamat: true,
  lokasiGang: true,
  wilayah: true,
  koordinat: true,
  foto: true,
  deskripsi: true,
  jamBuka: true,
  tahunBerdiri: true,
  whatsapp: true,
  spesialisasi: true,
  kategori: { select: { kategori: true }, orderBy: { urutan: "asc" } },
  gambar: { where: { jenis: "toko_galeri" }, select: { url: true }, orderBy: { id: "asc" }, take: 12 },
} as const;

function parseCoordinates(value: string): { latitude: number; longitude: number } | null {
  const match = /^\s*(-?(?:\d+(?:\.\d*)?|\.\d+))\s*,\s*(-?(?:\d+(?:\.\d*)?|\.\d+))\s*$/.exec(value);
  if (!match) return null;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    ? { latitude, longitude }
    : null;
}

const LEGACY_CATEGORY_MAP: Record<string, string> = {
  "Gerabah Alami": "Gerabah",
  "Guci & Hiasan": "Keramik Hias",
  "Tableware Kafe": "Porselen Halus",
  "Tableware & Cangkir": "Porselen Halus",
  "Aromaterapi": "Keramik Hias",
  "Edukasi Workshop": "Workshop Edukasi",
  "Custom & Art": "Keramik Hias",
};

function normalizeCategory(value: string): string {
  return LEGACY_CATEGORY_MAP[value] ?? value;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function resolvePublicPhoto(foto: string, req?: Request): string {
  if (!foto || /^https?:\/\//i.test(foto)) return foto;
  if (!foto.startsWith("/") || !env.publicAssetUrl) return foto;
  if (process.env.PUBLIC_ASSET_URL?.trim()) {
    return `${env.publicAssetUrl}${foto}`;
  }
  try {
    const assetUrl = new URL(env.publicAssetUrl);
    const reqHost = req?.hostname?.trim();
    if (LOCAL_HOSTS.has(assetUrl.hostname.toLowerCase()) && reqHost && !LOCAL_HOSTS.has(reqHost.toLowerCase())) {
      assetUrl.hostname = reqHost;
      return `${assetUrl.href.replace(/\/$/, "")}${foto}`;
    }
  } catch {
    // Fallback to static env.publicAssetUrl when URL parsing fails
  }
  return `${env.publicAssetUrl}${foto}`;
}

router.get("/shops", async (req, res) => {
  const shops = await prisma.toko.findMany({
    where: { aktifPublik: true, status: "terverifikasi" },
    select: publicShopSelect,
    orderBy: { nama: "asc" },
    take: 100,
  });
  res.json(
    shops.map(({ slug, nama, alamat, lokasiGang, wilayah, koordinat, foto, deskripsi, jamBuka, tahunBerdiri, whatsapp, spesialisasi, kategori, gambar }) => ({
      slug,
      nama,
      alamat,
      lokasiGang,
      wilayah,
      koordinat: parseCoordinates(koordinat),
      foto: resolvePublicPhoto(foto, req),
      galeri: (gambar ?? []).map((item) => resolvePublicPhoto(item.url, req)).filter(Boolean),
      deskripsi,
      jamBuka,
      tahunBerdiri,
      whatsapp,
      spesialisasi: normalizeCategory(spesialisasi),
      kategori: [...new Set(kategori.map((item) => normalizeCategory(item.kategori)))],
    })),
  );
});

router.get("/shops/:slug/products", async (req, res) => {
  const shop = await prisma.toko.findFirst({
    where: { slug: req.params.slug, aktifPublik: true, status: "terverifikasi" },
    select: { id: true },
  });
  if (!shop) {
    throw new HttpError(404, "Toko tidak ditemukan.");
  }
  const products = await prisma.produk.findMany({
    where: { tokoId: shop.id, aktifPublik: true },
    select: { id: true, nama: true, teknik: true, foto: true, kategori: true, bahan: true, harga: true, stokLabel: true },
    orderBy: { nama: "asc" },
    take: 200,
  });
  res.json(
    products.map(({ id, nama, teknik, foto, kategori, bahan, harga, stokLabel }) => ({
      id,
      nama,
      teknik,
      foto: resolvePublicPhoto(foto, req),
      kategori: normalizeCategory(kategori),
      bahan,
      harga,
      stokLabel,
    })),
  );
});


router.post("/ai-curator", aiCuratorLimiter, async (req, res, next) => {
  try {
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) throw new HttpError(400, "Prompt konsultasi wajib diisi.");
    if (prompt.length > 500) throw new HttpError(400, "Prompt maksimal 500 karakter.");
    const result = await askAiCurator(prompt);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

export default router;
