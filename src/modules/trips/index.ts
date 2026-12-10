import { Router } from "express";
import type { HttpModule } from "../types.js";

export const tripsModule: HttpModule = {
  id: "scheduling",
  basePath: "/trips",
  router: Router(),
};
