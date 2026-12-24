import { serverGames, type ServerGames } from "../../games/server";
import type { Db } from "./client";
import { MaintenanceRepo } from "./repositories/maintenance";
import { QuotasRepo } from "./repositories/quotas";
import { RunsRepo } from "./repositories/runs";
import { SavesRepo } from "./repositories/saves";
import { SessionsRepo } from "./repositories/sessions";
import { SocialGraphRepo } from "./repositories/social-graph";
import { UsersRepo } from "./repositories/users";

/** Every repository over one synchronous connection. Repositories always use
 * the root handle, so a transaction covers whatever they run inside `fn`. */
export class Store {
  readonly users: UsersRepo;
  readonly sessions: SessionsRepo;
  readonly socialGraph: SocialGraphRepo;
  readonly runs: RunsRepo;
  readonly saves: SavesRepo;
  readonly quotas: QuotasRepo;
  readonly maintenance: MaintenanceRepo;
  constructor(
    readonly db: Db,
    readonly games: ServerGames = serverGames,
  ) {
    this.users = new UsersRepo(db);
    this.sessions = new SessionsRepo(db);
    this.socialGraph = new SocialGraphRepo(db);
    this.runs = new RunsRepo(db, games);
    this.saves = new SavesRepo(db);
    this.quotas = new QuotasRepo(db);
    this.maintenance = new MaintenanceRepo(db);
  }
  /** Callbacks must be synchronous: no transaction may stay open across await. */
  transaction<T>(fn: () => T): T {
    // Drizzle's guard against async callbacks cannot resolve a generic T.
    return this.db.transaction(fn as () => never, {
      behavior: "immediate",
    }) as T;
  }
  close() {
    this.db.$client.close();
  }
}
