import { Router } from "express";
import { healthRouter } from "../health/health.routes.js";
import { httpModules } from "../modules/index.js";

export function createV1Router(): Router {
  const router = Router();
  router.use("/health", healthRouter);

  for (const httpModule of httpModules) {
    router.use(httpModule.basePath, httpModule.router);
  }

  return router;
}
