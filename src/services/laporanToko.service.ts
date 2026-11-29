import { prisma } from "../lib/prisma";
import { produkRepository } from "../repositories/produk.repository";
import { tokoRepository } from "../repositories/toko.repository";
import type { AdminUser, StatusToko } from "../types";

export type PeriodeLaporan = 7 | 30 | 90;
export const PERIODE_LAPORAN: readonly PeriodeLaporan[] = [7, 30, 90];

const formatTanggal = (date: Date, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", ...options }).format(date);

const wibDateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" });

export interface LaporanTokoData {
  sumber: "pelacakan";
  periode: PeriodeLaporan;
  periodeLabel: string;
  diperbaruiPada: string;
  ringkasan: {
    toko: { total: number; terverifikasi: number; aktifPublik: number };
    produk: { total: number; tersedia: number; preorder: number; habis: number; rataHarga: number };
    klikWhatsapp: { nilai: number; periodeSebelumnya: number; pertumbuhan: number | null; rataHarian: number };
  };
  tren: { label: string; tanggal: string; klikWhatsapp: number }[];
  perToko: {
    slug: string;
    nama: string;
    lokasiGang: string;
    status: StatusToko;
    aktifPublik: boolean;
    jumlahProduk: number;
    klikWhatsapp: number;
  }[];
  sebaranKategori: { nama: string; jumlahProduk: number; persen: number }[];
}

export const laporanTokoService = {
  async laporan(user: AdminUser, rawPeriode: PeriodeLaporan = 30): Promise<LaporanTokoData> {
    const periode: PeriodeLaporan = rawPeriode === 7 || rawPeriode === 30 || rawPeriode === 90 ? rawPeriode : 30;
    const now = new Date();
    const todayWibStart = new Date(`${wibDateFormat.format(now)}T00:00:00+07:00`);
    const currentWindowStart = new Date(todayWibStart.getTime() - (periode - 1) * 86_400_000);
    const previousWindowStart = new Date(currentWindowStart.getTime() - periode * 86_400_000);

    const [toko, produk] = await Promise.all([
      tokoRepository.findMany(prisma, user),
      produkRepository.findMany(prisma, user),
    ]);

    const slugs = toko.map((item) => item.slug);
    const whatsappClicks =
      slugs.length > 0
        ? await prisma.auditLog.findMany({
            where: { aksi: "whatsapp:klik", target: { in: slugs }, createdAt: { gte: previousWindowStart } },
            select: { target: true, createdAt: true },
            orderBy: { createdAt: "asc" },
          })
        : [];

    const currentClicks = whatsappClicks.filter((click) => click.createdAt >= currentWindowStart);
    const previousClicksCount = whatsappClicks.filter(
      (click) => click.createdAt >= previousWindowStart && click.createdAt < currentWindowStart,
    ).length;

    const clicksByWibDay = new Map<string, number>();
    const clicksBySlug = new Map<string, number>();
    for (const click of currentClicks) {
      const dayKey = wibDateFormat.format(click.createdAt);
      clicksByWibDay.set(dayKey, (clicksByWibDay.get(dayKey) ?? 0) + 1);
      if (click.target) clicksBySlug.set(click.target, (clicksBySlug.get(click.target) ?? 0) + 1);
    }

    const bucketCount = periode === 7 ? 7 : 6;
    const bucketDays = periode / bucketCount;
    const tren = Array.from({ length: bucketCount }, (_, index) => {
      const startDate = new Date(currentWindowStart.getTime() + index * bucketDays * 86_400_000);
      if (bucketDays === 1) {
        const tanggal = wibDateFormat.format(startDate);
        return {
          label: `${formatTanggal(startDate, { weekday: "short" })}, ${formatTanggal(startDate, { day: "numeric", month: "short" })}`,
          tanggal,
          klikWhatsapp: clicksByWibDay.get(tanggal) ?? 0,
        };
      }
      const endDate = new Date(startDate.getTime() + (bucketDays - 1) * 86_400_000);
      let klikWhatsapp = 0;
      for (let d = 0; d < bucketDays; d++) {
        const dayKey = wibDateFormat.format(new Date(startDate.getTime() + d * 86_400_000));
        klikWhatsapp += clicksByWibDay.get(dayKey) ?? 0;
      }
      return {
        label: `${formatTanggal(startDate, { day: "numeric", month: "short" })}–${formatTanggal(endDate, { day: "numeric", month: "short" })}`,
        tanggal: `${wibDateFormat.format(startDate)}..${wibDateFormat.format(endDate)}`,
        klikWhatsapp,
      };
    });

    const produkBySlug = new Map<string, number>();
    const kategoriMap = new Map<string, number>();
    let totalHarga = 0;
    for (const item of produk) {
      produkBySlug.set(item.tokoSlug, (produkBySlug.get(item.tokoSlug) ?? 0) + 1);
      const kat = item.kategori.trim() || "Lainnya";
      kategoriMap.set(kat, (kategoriMap.get(kat) ?? 0) + 1);
      totalHarga += item.harga;
    }

    const perToko = toko.map((item) => {
      const rawGang = item.lokasiGang.trim();
      const isPublic = item.status === "terverifikasi" && item.aktifPublik;
      return {
        slug: item.slug,
        nama: item.nama,
        lokasiGang: rawGang && rawGang !== "-" ? rawGang : "Lokasi belum diisi",
        status: item.status,
        aktifPublik: isPublic,
        jumlahProduk: produkBySlug.get(item.slug) ?? 0,
        klikWhatsapp: clicksBySlug.get(item.slug) ?? 0,
      };
    });

    const sebaranKategori = Array.from(kategoriMap.entries())
      .map(([nama, jumlahProduk]) => ({
        nama,
        jumlahProduk,
        persen: produk.length > 0 ? Math.round((jumlahProduk / produk.length) * 100) : 0,
      }))
      .sort((a, b) => b.jumlahProduk - a.jumlahProduk || a.nama.localeCompare(b.nama));

    return {
      sumber: "pelacakan" as const,
      periode,
      periodeLabel: `${periode} hari terakhir`,
      diperbaruiPada: `${formatTanggal(now, { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })} WIB`,
      ringkasan: {
        toko: {
          total: toko.length,
          terverifikasi: toko.filter((t) => t.status === "terverifikasi").length,
          aktifPublik: toko.filter((t) => t.status === "terverifikasi" && t.aktifPublik).length,
        },
        produk: {
          total: produk.length,
          tersedia: produk.filter((p) => p.status === "tersedia").length,
          preorder: produk.filter((p) => p.status === "preorder").length,
          habis: produk.filter((p) => p.status === "habis").length,
          rataHarga: produk.length > 0 ? Math.round(totalHarga / produk.length) : 0,
        },
        klikWhatsapp: {
          nilai: currentClicks.length,
          periodeSebelumnya: previousClicksCount,
          pertumbuhan:
            previousClicksCount > 0
              ? Math.round(((currentClicks.length - previousClicksCount) / previousClicksCount) * 1000) / 10
              : null,
          rataHarian: Math.round((currentClicks.length / periode) * 10) / 10,
        },
      },
      tren,
      perToko,
      sebaranKategori,
    };
  },
};
