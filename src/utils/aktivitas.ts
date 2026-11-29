/**
 * Mengubah baris audit_log menjadi kalimat yang mudah dibaca pengrajin
 * (linimasa Dashboard Toko & riwayat di Profil). Aksi yang tidak dikenal tetap ditampilkan apa adanya.
 */
export type JenisAktivitas = "produk" | "toko" | "akun" | "verifikasi";

export interface AuditRow {
  id: string;
  aksi: string;
  target: string;
  detail: string;
  createdAt: Date;
  oleh: string;
}

const LABEL: Record<string, { judul: string; jenis: JenisAktivitas }> = {
  "produk:update": { judul: "Data produk diperbarui", jenis: "produk" },
  "produk:public": { judul: "Visibilitas produk diubah", jenis: "produk" },
  "produk:visibility": { judul: "Visibilitas produk diubah", jenis: "produk" },
  "produk:create": { judul: "Produk baru ditambahkan", jenis: "produk" },
  "produk:delete": { judul: "Produk dihapus dari katalog", jenis: "produk" },
  "produk:foto": { judul: "Foto produk diperbarui", jenis: "produk" },
  "toko:create": { judul: "Toko didaftarkan", jenis: "toko" },
  "toko:update": { judul: "Profil toko diperbarui", jenis: "toko" },
  "toko:foto": { judul: "Foto sampul toko diunggah", jenis: "toko" },
  "toko:stempel": { judul: "Stempel otentikasi diunggah", jenis: "toko" },
  "toko:galeri_add": { judul: "Foto galeri toko ditambahkan", jenis: "toko" },
  "toko:galeri_delete": { judul: "Foto galeri toko dihapus", jenis: "toko" },
  "toko:delete": { judul: "Toko dihapus", jenis: "toko" },
  "pengajuan:verifikasi": { judul: "Toko diverifikasi paguyuban", jenis: "verifikasi" },
  "pengajuan:tolak": { judul: "Pengajuan toko ditolak", jenis: "verifikasi" },
  "pengajuan:koreksi": { judul: "Perbaikan KTP diminta admin", jenis: "verifikasi" },
  "pengajuan:ktp-diganti": { judul: "Foto KTP perbaikan diunggah", jenis: "verifikasi" },
  "akun:daftar": { judul: "Akun pengrajin didaftarkan", jenis: "akun" },
  "akun:status": { judul: "Status akun diubah admin", jenis: "akun" },
  "akun:password": { judul: "Kata sandi diganti", jenis: "akun" },
  "akun:sesi": { judul: "Perangkat lain dikeluarkan", jenis: "akun" },
  "akun:profil": { judul: "Nama tampilan diubah", jenis: "akun" },
  "akun:avatar": { judul: "Foto profil diperbarui", jenis: "akun" },
  "auth:login": { judul: "Login ke panel", jenis: "akun" },
  "auth:logout": { judul: "Keluar dari panel", jenis: "akun" },
  "auth:password": { judul: "Kata sandi diganti", jenis: "akun" },
  "auth:reset-request": { judul: "Permintaan reset kata sandi", jenis: "akun" },
  "auth:reset-password": { judul: "Kata sandi diatur ulang via email", jenis: "akun" },
  "whatsapp:klik": { judul: "Klik kontak WhatsApp wisatawan", jenis: "toko" },
};

const DETAIL_MAP: Record<string, string> = {
  "mobile-shop-card": "Dari kartu direktori aplikasi mobile",
  "mobile-shop-profile-kontak": "Dari halaman profil toko (mobile)",
  "mobile-shop-profile-produk": "Dari katalog produk toko (mobile)",
  "mobile-ai-kurator": "Dari rekomendasi AI Kurator (mobile)",
  "mobile-home": "Dari beranda aplikasi mobile",
  "aktifPublik=true": "Ditampilkan di direktori publik",
  "aktifPublik=false": "Disembunyikan dari direktori publik",
};

const FIELD_LABEL: Record<string, string> = {
  nama: "nama",
  pemilik: "pemilik",
  tahunBerdiri: "tahun berdiri",
  lokasiGang: "lokasi gang",
  jamBuka: "jam buka",
  aktifPublik: "status publik",
  spesialisasi: "spesialisasi",
  kategori: "kategori",
  deskripsi: "deskripsi",
  alamat: "alamat",
  koordinat: "koordinat",
  whatsapp: "WhatsApp",
  stokLabel: "label stok",
  harga: "harga",
  bahan: "bahan",
  teknik: "teknik",
  status: "status",
  akreditasi: "akreditasi",
  keterangan: "keterangan",
  nib: "NIB",
  wilayah: "wilayah",
};

function humanizeDetail(aksi: string, detail: string): string {
  const mapped = DETAIL_MAP[detail];
  if (mapped) return mapped;
  if (aksi.endsWith(":update") && /^[a-zA-Z]+(,[a-zA-Z]+)*$/.test(detail)) {
    const fields = detail
      .split(",")
      .map((f) => FIELD_LABEL[f] ?? f.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase());
    const shown = fields.slice(0, 4).join(", ");
    const extra = fields.length - 4;
    return extra > 0 ? `Memperbarui ${shown}, dan ${extra} lainnya` : `Memperbarui ${shown}`;
  }
  return detail;
}

export function toAktivitas(row: AuditRow) {
  const known = LABEL[row.aksi] ?? (row.aksi.startsWith("toko:otomatis") ? { judul: "Toko dibuat otomatis saat akun aktif", jenis: "toko" as const } : undefined);
  // Detail teknis (path berkas Blob, ukuran) tidak berguna bagi pengguna — cukup targetnya.
  const teknis = /\.(jpe?g|png|webp)\b|\bB\)$/.test(row.detail);
  const detail = teknis ? "" : humanizeDetail(row.aksi, row.detail);
  return {
    id: row.id,
    jenis: known?.jenis ?? ("toko" as JenisAktivitas),
    judul: known?.judul ?? row.aksi,
    keterangan: detail || row.target,
    oleh: row.oleh,
    waktu: row.createdAt.toISOString(),
  };
}
