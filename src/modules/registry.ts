import { MODULE_IDS, defineModule, type ModuleDescriptor, type ModuleId } from "@btp/modules";

export const apiModules: readonly ModuleDescriptor[] = MODULE_IDS.map((id) =>
  defineModule({ id, version: "0.0.0" }),
);

export type { ModuleDescriptor, ModuleId };
export { MODULE_IDS };
