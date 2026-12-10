import { Router } from "express";
import type { HttpModule } from "../types.js";

export const bookingsModule: HttpModule = {
  id: "booking",
  basePath: "/bookings",
  router: Router(),
};
