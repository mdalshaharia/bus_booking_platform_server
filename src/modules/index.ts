import { adminModule } from "./admin/index.js";
import { authModule } from "./auth/index.js";
import { bookingsModule } from "./bookings/index.js";
import { busesModule } from "./buses/index.js";
import { holdsModule, tripHoldsModule } from "./holds/index.js";
import { notificationsModule } from "./notifications/index.js";
import { operatorsModule } from "./operators/index.js";
import { paymentsModule } from "./payments/index.js";
import { refundsModule } from "./refunds/index.js";
import { routesModule } from "./routes/index.js";
import { publicTripModule, searchModule } from "./search/index.js";
import { publicSeatsModule, seatsModule } from "./seats/index.js";
import { ticketsModule } from "./tickets/index.js";
import { tripsModule } from "./trips/index.js";
import type { HttpModule } from "./types.js";
import { usersModule } from "./users/index.js";
import { webhooksModule } from "./webhooks/index.js";

export const httpModules: readonly HttpModule[] = [
  authModule,
  usersModule,
  operatorsModule,
  busesModule,
  routesModule,
  tripsModule,
  seatsModule,
  publicSeatsModule,
  tripHoldsModule,
  holdsModule,
  bookingsModule,
  paymentsModule,
  refundsModule,
  webhooksModule,
  ticketsModule,
  notificationsModule,
  searchModule,
  publicTripModule,
  adminModule,
];

export type { HttpModule } from "./types.js";
