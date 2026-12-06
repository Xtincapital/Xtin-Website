import { Router } from "express";
import { authenticate } from "../../middlewares/auth.js";
import { getFyersConfig, syncFyersToday } from "./fyers.controller.js";

const router = Router();

router.get("/journal/fyers/config", authenticate, getFyersConfig);
router.post("/journal/fyers/today", authenticate, syncFyersToday);

export default router;
