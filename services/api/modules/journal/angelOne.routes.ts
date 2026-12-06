import { Router } from "express";
import { authenticate } from "../../middlewares/auth.js";
import { syncAngelOneToday } from "./angelOne.controller.js";

const router = Router();

router.post("/journal/angelone/today", authenticate, syncAngelOneToday);

export default router;
