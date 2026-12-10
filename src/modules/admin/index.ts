import { Router } from "express";
import type { HttpModule } from "../types.js";

export const adminModule: HttpModule = {
  id: "access",
  basePath: "/admin",
  router: Router(),
};
