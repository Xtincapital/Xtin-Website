import { Router } from "express";
import { authenticate } from "../../middlewares/auth.js";
import { getUpstoxConfig, syncUpstoxToday } from "./upstox.controller.js";

const router = Router();

router.get("/journal/upstox/config", authenticate, getUpstoxConfig);
router.post("/journal/upstox/today", authenticate, syncUpstoxToday);

export default router;
