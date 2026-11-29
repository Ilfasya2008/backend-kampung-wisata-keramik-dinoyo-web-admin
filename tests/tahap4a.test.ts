import "./helpers";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { produkSeed } from "../src/data/produk.data";
import { tokoSeed } from "../src/data/toko.data";
import { AGENDA_PAGUYUBAN, filterAgendaMendatang } from "../src/services/beranda.service";
import { toAktivitas, type AuditRow } from "../src/utils/aktivitas";

const baseRow = (overrides: Partial<AuditRow>): AuditRow => ({
  id: "1",
  aksi: "toko:update",
  target: "toko-sari-asih",
  detail: "",
  createdAt: new Date("2026-11-29T08:00:00Z"),
  oleh: "Anda",
  ...overrides,
});

describe("Tahap 4A Backend: Humanize Audit Activity Logs & Filter Past Agenda", () => {
  it("maps whatsapp:klik label and humanizes mobile WhatsApp sources", () => {
    const cases: Array<[string, string]> = [
      ["mobile-shop-card", "Dari kartu direktori aplikasi mobile"],
      ["mobile-shop-profile-kontak", "Dari halaman profil toko (mobile)"],
      ["mobile-shop-profile-produk", "Dari katalog produk toko (mobile)"],
      ["mobile-ai-kurator", "Dari rekomendasi AI Kurator (mobile)"],
      ["mobile-home", "Dari beranda aplikasi mobile"],
    ];

    for (const [source, expected] of cases) {
      const result = toAktivitas(baseRow({ aksi: "whatsapp:klik", detail: source }));
      assert.equal(result.judul, "Klik kontak WhatsApp wisatawan");
      assert.equal(result.jenis, "toko");
      assert.equal(result.keterangan, expected);
    }
  });

  it("humanizes aktifPublik visibility toggles", () => {
    assert.equal(
      toAktivitas(baseRow({ aksi: "produk:visibility", detail: "aktifPublik=true" })).keterangan,
      "Ditampilkan di direktori publik",
    );
    assert.equal(
      toAktivitas(baseRow({ aksi: "produk:visibility", detail: "aktifPublik=false" })).keterangan,
      "Disembunyikan dari direktori publik",
    );
  });

  it("formats comma-separated field updates on :update actions with mapped labels and camelCase fallback", () => {
    const upToFour = toAktivitas(
      baseRow({ aksi: "toko:update", detail: "nama,tahunBerdiri,whatsapp,nib" }),
    );
    assert.equal(upToFour.keterangan, "Memperbarui nama, tahun berdiri, WhatsApp, NIB");

    const moreThanFour = toAktivitas(
      baseRow({
        aksi: "toko:update",
        detail: "nama,pemilik,tahunBerdiri,kategori,lokasiGang,jamBuka",
      }),
    );
    assert.equal(
      moreThanFour.keterangan,
      "Memperbarui nama, pemilik, tahun berdiri, kategori, dan 2 lainnya",
    );

    const camelFallback = toAktivitas(
      baseRow({ aksi: "produk:update", detail: "stokLabel,lokasiStok" }),
    );
    assert.equal(camelFallback.keterangan, "Memperbarui label stok, lokasi stok");

    // Non-field product titles with spaces stay intact on :update
    const productTitle = toAktivitas(
      baseRow({ aksi: "produk:update", detail: "Guci Pusaka Dinoyo" }),
    );
    assert.equal(productTitle.keterangan, "Guci Pusaka Dinoyo");
  });

  it("filters AGENDA_PAGUYUBAN so only dates >= today's WIB date are returned", () => {
    // 2026-11-29 10:00 UTC = 2026-11-29 17:00 WIB -> keeps 2026-11-29 and later, drops 2026-11-22
    const onNov29Wib = filterAgendaMendatang(AGENDA_PAGUYUBAN, new Date("2026-11-29T10:00:00Z"));
    assert.deepEqual(
      onNov29Wib.map((item) => item.tanggal),
      ["2026-11-29", "2026-12-06", "2026-12-13"],
    );

    // 2026-11-29 18:00 UTC = 2026-11-30 01:00 WIB -> drops 2026-11-29 as well
    const onNov30Wib = filterAgendaMendatang(AGENDA_PAGUYUBAN, new Date("2026-11-29T18:00:00Z"));
    assert.deepEqual(
      onNov30Wib.map((item) => item.tanggal),
      ["2026-12-06", "2026-12-13"],
    );

    // Past all static dates -> empty array
    const afterAll = filterAgendaMendatang(AGENDA_PAGUYUBAN, new Date("2027-01-01T00:00:00Z"));
    assert.deepEqual(afterAll, []);
  });

  it("keeps seed data free of UTF-8 mojibake", () => {
    for (const t of tokoSeed) {
      assert.doesNotMatch(t.deskripsi, /\?\?/);
      assert.doesNotMatch(t.keterangan, /\?\?/);
    }
    for (const p of produkSeed) {
      assert.doesNotMatch(p.bahan, /\?\?/);
    }
  });
});
