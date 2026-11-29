import { prisma } from "../lib/prisma";
import { auditRepository } from "../repositories/audit.repository";
import { pengajuanService } from "./pengajuan.service";
import { produkRepository } from "../repositories/produk.repository";
import { tokoRepository } from "../repositories/toko.repository";
import type { AdminUser } from "../types";
import { toAktivitas } from "../utils/aktivitas";
import { akunService } from "./akun.service";

const formatTanggal = (date: Date, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", ...options }).format(date);

const wibDateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" });

export const dashboardService = {
  async ringkasan(admin: AdminUser) {
    const { akunId: _akunId, ...publicAdmin } = admin as AdminUser & { akunId?: number | null };
    const now = new Date();
    const todayWibStart = new Date(`${wibDateFormat.format(now)}T00:00:00+07:00`);
    const currentWindowStart = new Date(todayWibStart.getTime() - 6 * 86_400_000);
    const previousWindowStart = new Date(todayWibStart.getTime() - 13 * 86_400_000);

    /**
     * Asynchronous I/O: tujuh query independen dikirim BERSAMAAN lewat Promise.all.
     * Masing-masing meminjam koneksi berbeda dari prisma, sehingga total waktu tunggu
     * ≈ query paling lambat, bukan jumlah semuanya (seperti bila di-await satu per satu).
     */
    const [toko, produk, kategori, akun, pengajuan, terakhir, whatsappClicks, aktivitasRows] = await Promise.all([
      tokoRepository.ringkasan(prisma, admin),
      produkRepository.ringkasan(prisma, admin),
      produkRepository.kategori(prisma, admin),
      akunService.ringkasan(),
      pengajuanService.findAll(),
      auditRepository.latest(prisma, "pengajuan:verifikasi"),
      prisma.auditLog.findMany({ where: { aksi: "whatsapp:klik", createdAt: { gte: previousWindowStart } }, orderBy: { createdAt: "asc" } }),
      auditRepository.recentAll(prisma, { limit: 8 }),
    ]);

    const currentClicks = whatsappClicks.filter((click) => click.createdAt >= currentWindowStart);
    const previousClicksCount = whatsappClicks.filter((click) => click.createdAt >= previousWindowStart && click.createdAt < currentWindowStart).length;
    const pertumbuhan = previousClicksCount > 0 ? Math.round(((currentClicks.length - previousClicksCount) / previousClicksCount) * 1000) / 10 : 0;

    const clicksByWibDay = new Map<string, number>();
    for (const click of currentClicks) {
      const dayKey = wibDateFormat.format(click.createdAt);
      clicksByWibDay.set(dayKey, (clicksByWibDay.get(dayKey) ?? 0) + 1);
    }

    return {
      admin: publicAdmin,
      tanggal: formatTanggal(now, { weekday: "long", day: "numeric", month: "long", year: "numeric" }),
      statistik: {
        toko: { nilai: toko.total, catatan: `${toko.menunggu} menunggu verifikasi berkas`, lencana: `+${pengajuan.filter((p) => p.status === "menunggu").length} baru` },
        produk: {
          nilai: produk.totalKoleksi,
          catatan: `Tersebar di ${kategori.length} kategori utama (${kategori.map((k) => k.nama).join(", ")})`,
          lencana: `${produk.stokTersedia} tersedia`,
        },
        pengrajin: { nilai: akun.total, catatan: `${akun.aktif} aktif mengelola etalase toko`, lencana: "Terverifikasi" },
        whatsapp: {
          nilai: currentClicks.length,
          catatan:
            previousClicksCount > 0
              ? `${pertumbuhan >= 0 ? "+" : ""}${pertumbuhan}% dibanding 7 hari sebelumnya`
              : "Total klik WhatsApp 7 hari terakhir",
          lencana: "7 hari",
        },
      },
      verifikasi: {
        pengajuan,
        tokoMenunggu: toko.menunggu,
        terakhirDisetujui: terakhir
          ? {
              nama: terakhir.target,
              catatan: `Diverifikasi oleh ${terakhir.oleh ?? "admin"} pada ${formatTanggal(terakhir.createdAt, { day: "numeric", month: "short", year: "numeric" })}`,
            }
          : { nama: "Belum ada verifikasi", catatan: "Belum ada pengajuan yang diverifikasi" },
        totalPendaftarTahunIni: akun.total,
      },
      whatsapp: {
        totalKlik: currentClicks.length,
        pertumbuhan,
        harian: Array.from({ length: 7 }, (_, index) => {
          const date = new Date(todayWibStart.getTime() - (6 - index) * 86_400_000);
          const dayKey = wibDateFormat.format(date);
          return { hari: formatTanggal(date, { weekday: "short" }), nilai: clicksByWibDay.get(dayKey) ?? 0 };
        }),
        gang: [],
      },
      kelasAkhirPekan: {
        judul: "Kelas Keramik Akhir Pekan",
        catatan: `${toko.terverifikasi} studio terverifikasi aktif menerima kunjungan`,
      },
      aktivitas: aktivitasRows.map(toAktivitas),
    };
  },
};
