import { Router } from "express";
import type { HttpModule } from "../types.js";

export const operatorsModule: HttpModule = {
  id: "tenancy",
  basePath: "/operators",
  router: Router(),
};
