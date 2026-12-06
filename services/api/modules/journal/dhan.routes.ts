import { Router } from "express";
import { authenticate } from "../../middlewares/auth.js";
import { getDhanConfig, startDhanLoginHandler, syncDhanToday } from "./dhan.controller.js";

const router = Router();

router.get("/journal/dhan/config", authenticate, getDhanConfig);
router.post("/journal/dhan/login", authenticate, startDhanLoginHandler);
router.post("/journal/dhan/today", authenticate, syncDhanToday);

export default router;
