import type { Router } from "express";
import type { ModuleId } from "@btp/modules";

export interface HttpModule {
  readonly id: ModuleId;
  readonly basePath: `/${string}`;
  readonly router: Router;
}
