import { Router } from "express";
import type { HttpModule } from "../types.js";

export const authModule: HttpModule = {
  id: "identity",
  basePath: "/auth",
  router: Router(),
};
