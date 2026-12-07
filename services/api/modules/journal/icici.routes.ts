import { Router } from "express";
import { authenticate } from "../../middlewares/auth.js";
import { getIciciConfig, syncIciciToday } from "./icici.controller.js";

const router = Router();

router.get("/journal/icici/config", authenticate, getIciciConfig);
router.post("/journal/icici/today", authenticate, syncIciciToday);

export default router;
