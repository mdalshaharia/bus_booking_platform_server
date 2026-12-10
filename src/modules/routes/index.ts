import { Router } from "express";
import type { HttpModule } from "../types.js";

export const routesModule: HttpModule = {
  id: "routing",
  basePath: "/routes",
  router: Router(),
};
