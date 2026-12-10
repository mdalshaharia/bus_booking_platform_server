import { Router } from "express";
import type { HttpModule } from "../types.js";

export const busesModule: HttpModule = {
  id: "fleet",
  basePath: "/buses",
  router: Router(),
};
