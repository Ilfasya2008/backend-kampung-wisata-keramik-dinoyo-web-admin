import { prisma } from "../lib/prisma";

export type PeriodeLaporan = 7 | 30 | 90;

const formatTanggal = (date: Date, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", ...options }).format(date);

const wibDateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" });

function normalizeLokasiGang(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "-") return "Lokasi belum diisi";
  const gangMatch = trimmed.match(/^(?:gg\.?|gang)\s+([ivxlcdm]+|\d+)\b/i);
  if (gangMatch) return `Gang ${gangMatch[1].toUpperCase()}`;
  if (/^jl\.?\s+mt\.?\s+haryono\b/i.test(trimmed)) return "Jl. MT Haryono";
  return trimmed.replace(/\s+no\.?\s*\S+.*$/i, "").trim() || "Lokasi belum diisi";
}

export const laporanService = {
  async ringkasan(rawPeriode: PeriodeLaporan = 30) {
    const periode: PeriodeLaporan = rawPeriode === 7 || rawPeriode === 30 || rawPeriode === 90 ? rawPeriode : 30;
    const now = new Date();
    const todayWibStart = new Date(`${wibDateFormat.format(now)}T00:00:00+07:00`);
    const currentWindowStart = new Date(todayWibStart.getTime() - (periode - 1) * 86_400_000);
    const previousWindowStart = new Date(currentWindowStart.getTime() - periode * 86_400_000);

    const [tokoRows, produkRows, akunGroups, whatsappClicks] = await Promise.all([
      prisma.toko.findMany({ select: { slug: true, nama: true, status: true, aktifPublik: true, lokasiGang: true } }),
      prisma.produk.findMany({ select: { kategori: true, status: true, aktifPublik: true } }),
      prisma.akun.groupBy({ by: ["status"], _count: true }),
      prisma.auditLog.findMany({
        where: { aksi: "whatsapp:klik", createdAt: { gte: previousWindowStart } },
        select: { target: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      }),
    ]);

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
    const trenWhatsapp = Array.from({ length: bucketCount }, (_, index) => {
      const startDate = new Date(currentWindowStart.getTime() + index * bucketDays * 86_400_000);
      if (bucketDays === 1) {
        const tanggal = wibDateFormat.format(startDate);
        return {
          label: `${formatTanggal(startDate, { weekday: "short" })}, ${formatTanggal(startDate, { day: "numeric", month: "short" })}`,
          tanggal,
          klik: clicksByWibDay.get(tanggal) ?? 0,
        };
      }
      const endDate = new Date(startDate.getTime() + (bucketDays - 1) * 86_400_000);
      let klik = 0;
      for (let d = 0; d < bucketDays; d++) {
        const dayKey = wibDateFormat.format(new Date(startDate.getTime() + d * 86_400_000));
        klik += clicksByWibDay.get(dayKey) ?? 0;
      }
      return {
        label: `${formatTanggal(startDate, { day: "numeric", month: "short" })}–${formatTanggal(endDate, { day: "numeric", month: "short" })}`,
        tanggal: `${wibDateFormat.format(startDate)}..${wibDateFormat.format(endDate)}`,
        klik,
      };
    });

    const lorongMap = new Map<string, { jumlahToko: number; tokoAktif: number }>();
    const tokoBySlug = new Map<string, (typeof tokoRows)[number]>();
    for (const toko of tokoRows) {
      tokoBySlug.set(toko.slug, toko);
      const lorong = normalizeLokasiGang(toko.lokasiGang);
      const entry = lorongMap.get(lorong) ?? { jumlahToko: 0, tokoAktif: 0 };
      entry.jumlahToko += 1;
      if (toko.status === "terverifikasi" && toko.aktifPublik) entry.tokoAktif += 1;
      lorongMap.set(lorong, entry);
    }
    const sebaranLorong = Array.from(lorongMap.entries())
      .map(([nama, { jumlahToko, tokoAktif }]) => ({
        nama,
        jumlahToko,
        tokoAktif,
        persen: tokoRows.length > 0 ? Math.round((jumlahToko / tokoRows.length) * 100) : 0,
      }))
      .sort((a, b) => b.jumlahToko - a.jumlahToko || a.nama.localeCompare(b.nama));

    const kategoriMap = new Map<string, number>();
    for (const produk of produkRows) {
      const kat = produk.kategori.trim() || "Lainnya";
      kategoriMap.set(kat, (kategoriMap.get(kat) ?? 0) + 1);
    }
    const sebaranKategori = Array.from(kategoriMap.entries())
      .map(([nama, jumlahProduk]) => ({
        nama,
        jumlahProduk,
        persen: produkRows.length > 0 ? Math.round((jumlahProduk / produkRows.length) * 100) : 0,
      }))
      .sort((a, b) => b.jumlahProduk - a.jumlahProduk || a.nama.localeCompare(b.nama));

    const topTokoWhatsapp = Array.from(clicksBySlug.entries())
      .map(([slug, klik]) => {
        const toko = tokoBySlug.get(slug);
        const rawGang = toko?.lokasiGang.trim() ?? "";
        return {
          slug,
          nama: toko?.nama ?? slug,
          lokasiGang: rawGang && rawGang !== "-" ? rawGang : "Lokasi belum diisi",
          klik,
        };
      })
      .sort((a, b) => b.klik - a.klik || a.nama.localeCompare(b.nama))
      .slice(0, 5);

    const akunCount = (status: "aktif" | "menunggu" | "ditangguhkan") =>
      akunGroups.find((g) => g.status === status)?._count ?? 0;
    const aktif = akunCount("aktif");
    const menungguAkun = akunCount("menunggu");
    const ditangguhkan = akunCount("ditangguhkan");

    return {
      periode,
      periodeLabel: `${periode} hari terakhir`,
      diperbaruiPada: `${formatTanggal(now, { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })} WIB`,
      ringkasan: {
        toko: {
          total: tokoRows.length,
          terverifikasi: tokoRows.filter((t) => t.status === "terverifikasi").length,
          menunggu: tokoRows.filter((t) => t.status === "menunggu").length,
          aktifPublik: tokoRows.filter((t) => t.status === "terverifikasi" && t.aktifPublik).length,
        },
        produk: {
          total: produkRows.length,
          tersedia: produkRows.filter((p) => p.status === "tersedia").length,
          preorder: produkRows.filter((p) => p.status === "preorder").length,
          habis: produkRows.filter((p) => p.status === "habis").length,
          aktifPublik: produkRows.filter((p) => p.aktifPublik).length,
        },
        pengrajin: {
          total: akunGroups.reduce((sum, g) => sum + g._count, 0),
          aktif,
          menunggu: menungguAkun,
          ditangguhkan,
        },
        whatsapp: {
          totalKlik: currentClicks.length,
          periodeSebelumnya: previousClicksCount,
          pertumbuhan:
            previousClicksCount > 0
              ? Math.round(((currentClicks.length - previousClicksCount) / previousClicksCount) * 1000) / 10
              : null,
          rataHarian: Math.round((currentClicks.length / periode) * 10) / 10,
        },
      },
      trenWhatsapp,
      sebaranLorong,
      sebaranKategori,
      topTokoWhatsapp,
    };
  },
};
