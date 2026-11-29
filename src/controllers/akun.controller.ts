import { Readable } from "node:stream";
import type { Request, Response } from "express";
import { storage } from "../lib/storage";
import { currentUser } from "../middleware/authMiddleware";
import { type AkunFilter, akunService, type TokoOtomatis } from "../services/akun.service";
import type { StatusAkun } from "../types";

export const akunController = {
  async list(req: Request, res: Response) {
    const [data, ringkasan, riwayat] = await Promise.all([
      akunService.findAll(req.validated.query as AkunFilter),
      akunService.ringkasan(),
      akunService.riwayat(),
    ]);
    res.success(data, { meta: { total: data.length, ringkasan, riwayat } });
  },

  async fotoKtp(req: Request<{ id: string }>, res: Response) {
    const pathname = await akunService.findFotoKtp(Number(req.params.id));
    if (!pathname) return res.sendStatus(404);
    const result = await storage.readPrivate(pathname);
    if (!result?.stream) return res.sendStatus(404);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", result.blob.contentType ?? "application/octet-stream");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return new Promise<void>((resolve, reject) => {
      Readable.fromWeb(result.stream as ReadableStream<Uint8Array>).pipe(res).on("finish", resolve).on("error", reject);
    });
  },

  async updateStatus(req: Request, res: Response) {
    const { status } = req.validated.body as { status: StatusAkun };
    // Akun yang tidak lagi aktif langsung "ditendang": sesinya dicabut dalam transaksi yang sama.
    // Akun yang diaktifkan langsung ditautkan ke tokonya (lihat akunService).
    const { akun, sesiDicabut, toko } = await akunService.updateStatus(currentUser(req), Number(req.params.id), status);
    res.success(akun, { message: `Status akun ${akun.nama} diperbarui.${pesanToko(toko)}`, meta: { sesiDicabut, toko } });
  },
};

function pesanToko(toko: TokoOtomatis | undefined): string {
  if (!toko || toko.aksi === "sudah-terhubung") return "";
  if (toko.aksi === "dilewati") return ` Toko tidak dihubungkan: ${toko.alasan}.`;
  if (toko.aksi === "dibuat") return ` Toko "${toko.nama}" dibuat & dihubungkan (menunggu verifikasi).`;
  return ` Dihubungkan ke toko "${toko.nama}".`;
}
