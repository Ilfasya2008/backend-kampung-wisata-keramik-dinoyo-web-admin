import { Router } from "express";
import { analyticsController } from "../controllers/analytics.controller";
import { analyticsLimiter } from "../middleware/rateLimiter";
import { validate } from "../middleware/validate";
import { whatsappAnalyticsSchema } from "../validators";

const router = Router();
router.post("/whatsapp", analyticsLimiter, validate({ body: whatsappAnalyticsSchema }), analyticsController.whatsapp);
export default router;
