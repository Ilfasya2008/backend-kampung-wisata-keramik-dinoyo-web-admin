import type { Request, Response } from "express";
import { currentUser } from "../middleware/authMiddleware";
import { dashboardService } from "../services/dashboard.service";
import { type PeriodeLaporan, laporanService } from "../services/laporan.service";
import { HttpError } from "../utils/httpError";

export const reportController = {
  async dashboard(req: Request, res: Response) {
    res.success(await dashboardService.ringkasan(currentUser(req)));
  },

  /**
   * Segmen opsional: `/laporan` → seluruh laporan, `/laporan/:bagian` → satu bagian saja.
   * Mendukung `?periode=7|30|90` (default 30).
   */
  async laporan(req: Request<{ bagian?: string }>, res: Response) {
    const rawPeriode = Number(req.query.periode);
    const periode: PeriodeLaporan = rawPeriode === 7 || rawPeriode === 30 || rawPeriode === 90 ? rawPeriode : 30;
    const data = await laporanService.ringkasan(periode);
    const { bagian } = req.params;
    if (!bagian) {
      res.success(data);
      return;
    }
    if (!Object.hasOwn(data, bagian)) {
      throw new HttpError(404, `Bagian laporan "${bagian}" tidak ada`, {
        details: { tersedia: Object.keys(data) },
      });
    }
    res.success(data[bagian as keyof typeof data], { meta: { bagian } });
  },
};
