import { Router } from "express";
import type { HttpModule } from "../types.js";

export const ticketsModule: HttpModule = {
  id: "ticketing",
  basePath: "/tickets",
  router: Router(),
};
