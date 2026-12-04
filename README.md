# Dinoyo Admin API — Express.js 5 + Prisma ORM + AI Curator

REST API terpusat untuk **Web Admin (Next.js 16)** dan **Aplikasi Mobile (Flutter)** Kampung Wisata Keramik Dinoyo, Kota Malang. Data disimpan di **MySQL / TiDB Cloud Serverless** melalui **Prisma ORM 7** (`@prisma/adapter-mariadb`), dilengkapi cloud storage **Vercel Blob**, pengiriman email **Resend**, serta layanan **AI Kurator Keramik (Google Gemini + RAG)**.

- **API Produksi:** <https://api.keramikdinoyoweb.my.id/api>
- **Web Admin Produksi:** <https://keramikdinoyoweb.my.id>
- **Repositori Terkait:**
  - Frontend Web Admin: <https://github.com/Ilfasya2008/frontend-kampung-wisata-keramik-dinoyo-web-admin>
  - Aplikasi Mobile (Flutter): <https://github.com/Ilfasya2008/Kampung-Wisata-Keramik-Dinoyo-Mobile>

---

## Identitas Kelompok

- **Mata Kuliah:** Pemrograman Mobile (VTS50032) & Pengembangan Sistem Terintegrasi — UAS Semester Gasal 2025/2026
- **Program Studi / Kelas:** Teknologi Informasi — **T3F**, Fakultas Vokasi, Universitas Brawijaya
- **Kelompok:** 6

| Nama Anggota | NIM | Peran & Kontribusi |
| --- | --- | --- |
| **Mohammed Almeerzia Ilfasya** | `253140707111076` | Pengembangan sistem full-stack (REST API, Database MySQL, Integrasi AI, Web Admin, Mobile Flutter, & Deployment) |
| **Raymond Elroy Berutu** | `253140707111086` | Anggota Kelompok |
| **Muhammad Rafie Rahadian** | `253140707111073` | Anggota Kelompok |

---

## Fitur & Endpoint Utama

- **Autentikasi & Otorisasi (`/api/auth/*`):** Login, registrasi pengrajin, reset password via email, manajemen sesi token/cookie `HttpOnly`, serta kontrol akses RBAC + ABAC (`src/auth/policy.ts`).
- **Manajemen Toko, Produk, Pengajuan, Akun, & Laporan (`/api/toko`, `/api/produk`, `/api/pengajuan`, `/api/akun`, `/api/dashboard`, `/api/laporan`, `/api/gambar`):** CRUD tervalidasi skema, transaksi multi-langkah Prisma, dan unggah media ke Vercel Blob.
- **Endpoint Publik Mobile App (`/api/public/shops`, `/api/public/shops/:slug/products`, `/api/analytics/whatsapp`):** Menyajikan data toko dan produk terverifikasi dari MySQL untuk aplikasi Flutter serta mencatat klik WhatsApp ke `audit_log`.
- **AI Kurator Keramik (`/api/public/ai-curator`):** Menggunakan Google Gemini (`gemini-3.5-flash-lite`) dengan **RAG** dari data toko & produk aktif di MySQL. Dilengkapi guard *prompt injection* (`detectPromptInjection`), anonimisasi PII (`anonymizePromptInput`), *rate limiting* (`aiCuratorLimiter`), validasi skema JSON (`validateAiCuratorOutput`), dan persistensi hasil ke tabel `ai_insights`.

---

## Arsitektur Backend & Skema Database

### Alur Kode
```text
app.ts (middleware global: requestContext, securityHeaders/Helmet, rateLimiter, CORS, logger)
  → routes/*.routes.ts (authenticate, requirePermission, validate, cacheControl)
    → controllers/ (baca req.validated, balas lewat res.success)
      → services/ (logika bisnis, AI RAG service, withTransaction = prisma.$transaction)
        → repositories/ (Prisma Client, transformasi model → JSON API)
          → lib/prisma.ts (PrismaClient + adapter MariaDB + TLS opsional)
            → MySQL / TiDB Cloud
```

### Kategori Tabel Database (`prisma/schema.prisma`)
1. **Pengguna & Peran:** `users`, `akun`, `user_toko`, `sessions`, `password_reset_tokens`
2. **Data Master:** `toko`, `toko_kategori`, `kategori_produk`, `produk`, `gambar`
3. **Transaksi & Aktivitas:** `pengajuan`, `ktp_upload_tokens`
4. **Hasil AI:** `ai_insights`
5. **Audit & Logging:** `audit_log`

Seluruh tabel menggunakan relasi foreign key dan indeks (`@@index`, `@unique`) untuk efisiensi query.

---

## Panduan Menjalankan & Perintah Database

```bash
# 1. Nyalakan MySQL lokal (XAMPP) atau siapkan TiDB Cloud (DB_SSL=true)
npm install            # juga menjalankan prisma generate
cp .env.example .env   # isi DB_*, CLIENT_ORIGIN, GEMINI_API_KEY, RESEND_API_KEY, dll.
npm run db:reset       # hapus & buat ulang tabel lewat migrasi + isi data awal
npm run dev            # watch mode via tsx → http://localhost:4000/api
npm run build          # prisma generate + kompilasi ke dist/
npm start              # jalankan hasil build
npm test               # jalankan suite pengujian (node:test + supertest)
```

| Perintah | Kegunaan |
| --- | --- |
| `npm run db:migrate -- --name <nama>` | Buat file migrasi baru setelah mengubah `prisma/schema.prisma` |
| `npm run db:deploy` | Jalankan migrasi yang belum diterapkan (aman untuk produksi) |
| `npm run db:status` | Cek status migrasi |
| `npm run db:seed` / `npm run db:katalog` | Isi ulang data demo / tambah data katalog toko & produk |
| `npm run db:studio` | Buka Prisma Studio |
| `npm run typecheck` | Pemeriksaan tipe TypeScript |

Error dari lapisan mana pun (termasuk Promise yang reject dan error Prisma `P2002`/`P2025`) ditangani terpusat oleh `src/middleware/errorHandler.ts`.

---

## Daftar Library Utama (`package.json`)

| Library | Kegunaan |
| --- | --- |
| `express` (`^5.2`), `cors`, `cookie-parser`, `compression` | Server REST API modular, CORS, cookie sesi, dan kompresi respons |
| `@prisma/client`, `@prisma/adapter-mariadb`, `prisma` | ORM bertipe aman, migrasi skema, dan connection pool MySQL/TiDB |
| `helmet`, `express-rate-limit` | Header keamanan HTTP dan pembatasan laju request |
| `pino`, `pino-http` | Logging terstruktur JSON dengan sensor field sensitif |
| `@vercel/blob`, `resend` | Penyimpanan media cloud dan pengiriman email reset kata sandi |
| `tsx`, `typescript`, `supertest` | Runtime development, kompilasi, dan pengujian endpoint API |
