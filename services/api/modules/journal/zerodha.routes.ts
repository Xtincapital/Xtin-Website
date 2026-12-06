import { Router } from "express";
import { authenticate } from "../../middlewares/auth.js";
import { getZerodhaConfig, syncZerodhaToday } from "./zerodha.controller.js";

const router = Router();

router.get("/journal/zerodha/config", authenticate, getZerodhaConfig);
router.post("/journal/zerodha/today", authenticate, syncZerodhaToday);

export default router;
