import { Router } from "express";
import type { HttpModule } from "../types.js";

export const usersModule: HttpModule = {
  id: "identity",
  basePath: "/users",
  router: Router(),
};
