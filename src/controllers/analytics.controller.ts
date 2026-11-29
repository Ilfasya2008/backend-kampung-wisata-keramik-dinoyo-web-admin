import type { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { HttpError } from "../utils/httpError";

export const analyticsController = {
  async whatsapp(req: Request, res: Response) {
    const { tokoSlug, sumber } = req.validated.body as { tokoSlug: string; sumber: string };
    const toko = await prisma.toko.findFirst({ where: { slug: tokoSlug, aktifPublik: true, status: "terverifikasi" }, select: { id: true } });
    if (!toko) throw new HttpError(404, "Toko tidak ditemukan");
    await prisma.auditLog.create({ data: { aksi: "whatsapp:klik", target: tokoSlug, detail: sumber.slice(0, 255) } });
    return res.status(204).end();
  },
};
