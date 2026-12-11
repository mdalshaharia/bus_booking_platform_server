import type { HttpModule } from "../types.js";
import { authRouter } from "./router.js";

export const authModule: HttpModule = {
  id: "identity",
  basePath: "/auth",
  router: authRouter,
};
