import { Router } from "express";
import { authenticate } from "../../middlewares/auth.js";
import { syncGrowwToday } from "./groww.controller.js";

const router = Router();

router.post("/journal/groww/today", authenticate, syncGrowwToday);

export default router;
