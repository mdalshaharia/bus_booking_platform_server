import { Router } from "express";
import type { HttpModule } from "../types.js";

export const notificationsModule: HttpModule = {
  id: "notifications",
  basePath: "/notifications",
  router: Router(),
};
