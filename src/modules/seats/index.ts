import { Router } from "express";
import type { HttpModule } from "../types.js";

export const seatsModule: HttpModule = {
  id: "inventory",
  basePath: "/seats",
  router: Router(),
};
