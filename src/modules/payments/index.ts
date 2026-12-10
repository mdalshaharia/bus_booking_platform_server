import { Router } from "express";
import type { HttpModule } from "../types.js";

export const paymentsModule: HttpModule = {
  id: "payments",
  basePath: "/payments",
  router: Router(),
};
