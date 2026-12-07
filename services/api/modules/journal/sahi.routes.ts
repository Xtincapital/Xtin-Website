import { Router } from "express";
import { authenticate } from "../../middlewares/auth.js";
import { getSahiConfig, syncSahiToday } from "./sahi.controller.js";

const router = Router();

router.get("/journal/sahi/config", authenticate, getSahiConfig);
router.post("/journal/sahi/today", authenticate, syncSahiToday);

export default router;
