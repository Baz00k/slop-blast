import { sameRun, type BaseRun } from "../games/game";
import { validRecords } from "../games/records";
import { gameQuery } from "../games/registry";
import type {
  AccountRecords,
  CloudSave,
  PlayCheckpoint,
  SaveSnapshot,
  SocialSession,
} from "../social-types";
import { SocialError, SupersededError, errorMessage } from "./client";
import { clientId } from "./id";
import { MoveJournal, journals, validCheckpoint } from "./journal";
import {
  readSocial,
  socialKeys,
  SOCIAL_PREFIX,
  type GameStore,
  type LocalArchive,
} from "./proof";
import { gameKey, read, save, STORAGE_PREFIX } from "../storage";
import type { RankedFinish } from "./rank-feedback";

type PendingSave<R extends BaseRun> = {
  revision: number;
  mutationId: string;
  snapshot: SaveSnapshot<R>;
};
type Binding<R extends BaseRun> = {
  owner: string;
  writer: string;
  base: CloudSave<R>;
  local: SaveSnapshot<R>;
  pending: PendingSave<R> | null;
};
type LocalLink<R extends BaseRun> = {
  owner: string | null;
  journalId: string | null;
  game: R;
  writer?: string;
  leaseUntil?: number;
};
export type AutomationState<R extends BaseRun = BaseRun> = {
  rankedFinish: RankedFinish | null;
  records: AccountRecords | null;
  syncState:
    | "off"
    | "loading"
    | "saving"
    | "saved"
    | "queued"
    | "conflict"
    | "error";
  conflict: { local: SaveSnapshot<R>; remote: SaveSnapshot<R> } | null;
  notice: string;
  error: string;
  archive: LocalArchive<R> | null;
};
export type AutomationTransport = <T>(
  path: string,
  method?: string,
  body?: unknown,
) => Promise<T>;
export type AutomationOptions<R extends BaseRun = BaseRun> = {
  call: AutomationTransport;
  replace: (snapshot: SaveSnapshot<R>) => void;
  changed: () => void;
  online: () => boolean;
  /** All mutations are serialized across same-origin tabs, including their identity read. */
  lock?: <T>(work: () => Promise<T>) => Promise<T>;
};
const equal = <R extends BaseRun>(
  a: SaveSnapshot<R> | null,
  b: SaveSnapshot<R> | null,
) => !!a && !!b && a.mode === b.mode && sameRun(a.game, b.game);
const bindingKey = (owner: string, mode: string) =>
  `automation:binding:${owner}:${mode}`;
const outboxKey = "automation:outbox";
/** Games retained per device across every game, never a cap on moves in the
 * selected one. Overflow is preserved as ordinary recovery copies before its
 * ranking history is removed. */
export const MAX_JOURNAL_OUTBOX = 32;
const WRITER_LEASE_MS = 5 * 60_000;
// A transition (or another coordinator on this page) must not reclaim a packet
// while its request still owns the journal. Settlement runs pruning again.
const inFlightJournals = new Set<MoveJournal<never>>();
/** Journals other games still hold against the shared cap. */
function retainedElsewhere(own: string) {
  let count = 0;
  for (const key of socialKeys("")) {
    const name = key.slice(SOCIAL_PREFIX.length);
    if (name === own || !/^(?:[a-z0-9-]+:)?automation:outbox$/.test(name))
      continue;
    const ids = readSocial<unknown>(name);
    if (Array.isArray(ids)) count += ids.length;
  }
  return count;
}

/** How long to wait before sending what a game that is not on screen still owes
 * this account, or null if it owes nothing. Reads stored data only: finding
 * nothing must not load the engine. A live writer is another tab with the game
 * open, which sends it itself, or a page that closed without letting go. */
export function syncDelay(id: string, owner: string): number | null {
  const readKey = <T>(key: string) => readSocial<T>(gameKey(id, key));
  const session = read<{ mode?: unknown; seed?: unknown } | null>(
    gameKey(id, "session"),
    null,
    (value): value is { mode?: unknown; seed?: unknown } =>
      typeof value === "object",
  );
  const mode = session?.mode;
  if (typeof mode !== "string") return null;
  const link =
    readKey<LocalLink<BaseRun>>(`automation:local:${mode}`) ??
    readKey<LocalLink<BaseRun>>(
      `automation:local:${mode}:${String(session?.seed)}`,
    );
  if (link?.owner !== owner) return null;
  const delay = link.writer
    ? Math.max(0, (link.leaseUntil ?? 0) - Date.now())
    : 0;
  const binding = readKey<Binding<BaseRun>>(bindingKey(owner, mode));
  const saved = binding?.base?.snapshot?.game;
  if (binding?.pending || !saved || !link.game || !sameRun(saved, link.game))
    return delay;
  const ids = readKey<unknown>(outboxKey);
  const unsent =
    Array.isArray(ids) &&
    ids.some((journalId) => {
      const meta = readKey<MoveJournal["meta"]>(`journal:${journalId}`);
      return (
        meta?.owner === owner &&
        meta.eligible &&
        meta.ended &&
        (!meta.checkpoint ||
          !!meta.pending ||
          meta.end > meta.checkpoint.state.moves)
      );
    });
  return unsent ? delay : null;
}

/** Owns asynchronous side effects, not React or gameplay. Every operation captures
 * the owner generation; rotation preserves packets, account changes invalidate work.
 * All mutable logs live in request-sized disk segments, never in render state. */
export class GameAutomation<R extends BaseRun = BaseRun> {
  state: AutomationState<R> = {
    rankedFinish: null,
    records: null,
    syncState: "off",
    conflict: null,
    notice: "",
    error: "",
    archive: null,
  };
  owner: string | null = null;
  mode: string;
  game: R;
  journal: MoveJournal<R> | null = null;
  localOwner: string | null = null;
  writer = clientId();
  stale = false;
  private generation = 0;
  private selection = 0;
  private binding: Binding<R> | null = null;
  private bootstrapped = false;
  private busy: Promise<void> | null = null;
  private live = true;
  private retryAt = 0;
  private failures = 0;
  private seenOwner = false;
  private outbox = new Map<string, MoveJournal<R>>();
  private readonly journals;
  constructor(
    private readonly store: GameStore<R>,
    mode: string,
    game: R,
    private options: AutomationOptions<R>,
  ) {
    this.journals = journals(store);
    this.mode = mode;
    this.game = game;
    this.loadLocal();
    this.pruneJournals();
  }
  get rules() {
    return this.store.game;
  }
  /** Names this game in requests; empty for Blast, as it always was. */
  private query(separator = "&") {
    return gameQuery(this.rules.id, separator);
  }
  private linkKey(mode: string, game: R) {
    return `automation:local:${this.rules.slot(mode, game.seed)}`;
  }
  /** Requests in flight for this game; other games' journals never mix. */
  private inFlight() {
    return ([...inFlightJournals] as unknown as MoveJournal<R>[]).filter(
      (journal) => journal.store.game.id === this.rules.id,
    );
  }
  /** Refresh foreign journals before classifying links: another tab may have
   * appended or compacted since our previous sweep. Only our selected journal
   * and requests still in flight are allowed to keep their in-memory metadata. */
  private pruneJournals() {
    const protectedIds = new Set(this.inFlight().map((j) => j.meta.id));
    if (this.journal) protectedIds.add(this.journal.meta.id);
    const indexed = this.store.readKey<unknown>(outboxKey);
    const ids = new Set(this.outbox.keys());
    if (Array.isArray(indexed))
      for (const id of indexed) if (typeof id === "string") ids.add(id);
    for (const id of ids) {
      if (protectedIds.has(id)) continue;
      const journal = this.journals.load(id);
      if (journal) this.outbox.set(id, journal);
      else this.outbox.delete(id);
    }
    const bindings = new Map<string, Binding<R>>();
    for (const key of this.store.keys("automation:binding:")) {
      const binding = this.store.readKey<Binding<R>>(key);
      if (
        binding &&
        typeof binding.owner === "string" &&
        this.store.validateSnapshot(binding.local) &&
        key === bindingKey(binding.owner, binding.local.mode)
      )
        bindings.set(bindingKey(binding.owner, binding.local.mode), binding);
    }
    const active = new Set<string>();
    const liveWriters = new Set<string>();
    const links: { key: string; link: LocalLink<R> }[] = [];
    for (const key of this.store.keys("automation:local:")) {
      const link = this.store.readKey<LocalLink<R>>(key);
      if (!link || typeof link.journalId !== "string" || !link.game) continue;
      links.push({ key, link });
      for (const mode of this.rules.meta.rankedModes) {
        if (key !== this.linkKey(mode, link.game)) continue;
        let journal = this.outbox.get(link.journalId);
        if (!journal) {
          journal = this.journals.load(link.journalId) ?? undefined;
          if (journal) this.outbox.set(link.journalId, journal);
        }
        if (
          journal?.meta.owner === link.owner &&
          journal.meta.mode === mode &&
          (sameRun(journal.meta.state, link.game) ||
            journal.contains(link.game))
        ) {
          // The journal write can beat its link by a move. A proved ancestor
          // is current too, including for an unclaimed guest game.
          active.add(link.journalId);
          if (link.writer && (link.leaseUntil ?? 0) > Date.now())
            liveWriters.add(link.journalId);
        }
      }
    }
    for (const binding of bindings.values()) {
      const ref = binding.local.checkpoint;
      if (!ref) continue;
      for (const key of this.store.keys("journal:")) {
        if (key.includes(":segment:")) continue;
        const meta = this.store.readKey<MoveJournal<R>["meta"]>(key);
        if (
          !meta ||
          meta.owner !== binding.owner ||
          meta.checkpoint?.runId !== ref.runId
        )
          continue;
        const journal = this.outbox.get(meta.id) ?? this.journals.load(meta.id);
        if (
          journal &&
          journal.meta.mode === binding.local.mode &&
          (sameRun(journal.meta.state, binding.local.game) ||
            journal.contains(binding.local.game))
        ) {
          this.outbox.set(meta.id, journal);
          active.add(meta.id);
        }
      }
    }
    for (const journal of this.inFlight())
      this.outbox.set(journal.meta.id, journal);
    if (this.journal) this.outbox.set(this.journal.meta.id, this.journal);
    // Signing into another account can overwrite the mode's local-link key.
    // The prior owner's latest binding still owns its unfinished journal.
    for (const [id, journal] of this.outbox) {
      if (!journal.meta.owner) continue;
      const binding = bindings.get(
        bindingKey(journal.meta.owner, journal.meta.mode),
      );
      if (
        binding &&
        (sameRun(binding.local.game, journal.meta.state) ||
          journal.contains(binding.local.game))
      )
        active.add(id);
    }
    for (const [id, journal] of this.outbox) {
      if (protectedIds.has(id)) continue;
      const { meta } = journal;
      if (
        (!meta.owner && !active.has(id)) ||
        !meta.eligible ||
        (meta.checkpoint?.completed && !journal.remaining && !meta.pending) ||
        (!(meta.ended || meta.state.over) && !active.has(id))
      )
        this.outbox.delete(id);
    }
    // Oldest queued games first, then old per-owner/mode bindings. A foreign
    // owner's legitimate pending game is never silently thrown away.
    // A short writer lease protects real open tabs from overflow eviction. It
    // is released on navigation/disposal, so links to old seeds still fit
    // the same bound. As with in-flight requests, >32 live writers defer eviction.
    const overflow = [...this.outbox].filter(
      ([id]) => !protectedIds.has(id) && !liveWriters.has(id),
    );
    overflow.sort(([a], [b]) => Number(active.has(a)) - Number(active.has(b)));
    const limit =
      MAX_JOURNAL_OUTBOX - retainedElsewhere(gameKey(this.rules.id, outboxKey));
    for (const [id, journal] of overflow) {
      if (this.outbox.size <= limit) break;
      try {
        this.store.archiveLocal(
          this.store.snapshotOf(journal.meta.mode, journal.meta.state),
        );
        this.outbox.delete(id);
        this.state.notice =
          "Older games were kept as ordinary recovery copies on this device.";
      } catch {
        // Refuse destructive eviction if even a small ordinary recovery copy
        // cannot be written. Existing boards and request identities stay safe.
        this.state.notice =
          "This device is low on storage. Older pending games could not be archived.";
        break;
      }
    }
    for (const { key, link } of links)
      if (link.journalId && !this.outbox.has(link.journalId))
        this.store.writeKey(key, {
          ...link,
          journalId: null,
        });
    // Includes corrupt metadata, interrupted writes, and IDs missing from the
    // index. Never touch ordinary game keys, another mode's board, or backups.
    for (const key of this.store.keys("journal:")) {
      const id = key.slice("journal:".length).split(":")[0]!;
      if (!this.outbox.has(id)) this.store.writeKey(key, null);
    }
    this.store.writeKey(outboxKey, [...this.outbox.keys()]);
  }
  updateOptions(options: AutomationOptions<R>) {
    this.options = options;
  }
  private emit() {
    if (this.live) this.options.changed();
  }
  private set(patch: Partial<AutomationState>) {
    Object.assign(this.state, patch);
    this.emit();
  }
  private loadLocal() {
    const local = this.store.readKey<LocalLink<R>>(
      this.linkKey(this.mode, this.game),
    );
    const matches =
      local &&
      local.game?.seed === this.game.seed &&
      local.game.moves >= this.game.moves;
    // Even changed/corrupted metadata must never turn an owned board into a guest.
    this.localOwner = local?.game?.seed === this.game.seed ? local.owner : null;
    this.journal =
      matches && local.journalId
        ? this.journals.load(local.journalId, this.game)
        : null;
    if (!this.journal && !this.localOwner)
      this.journal = this.journals.fresh(this.mode, this.game);
    this.persistLocal();
  }
  private persistLocal() {
    if (this.stale) return;
    if (
      !this.store.writeKey(this.linkKey(this.mode, this.game), {
        owner: this.localOwner,
        journalId: this.journal?.meta.id ?? null,
        game: this.game,
        writer: this.writer,
        leaseUntil: Date.now() + WRITER_LEASE_MS,
      } satisfies LocalLink<R>)
    ) {
      if (this.journal) {
        this.journal.meta.eligible = false;
        this.journal.persist();
      }
      if (this.localOwner) this.stale = true;
      this.state.notice =
        "This device is low on storage. Keep playing; some progress may not sync.";
    }
    if (!this.localOwner)
      this.store.writeKey(
        `automation:guest:${this.mode}`,
        this.store.snapshotOf(this.mode, this.game),
      );
  }
  private touchLocal(release = false) {
    const key = this.linkKey(this.mode, this.game);
    const link = this.store.readKey<LocalLink<R>>(key);
    if (
      this.stale ||
      link?.writer !== this.writer ||
      link.journalId !== (this.journal?.meta.id ?? null) ||
      link.owner !== this.localOwner ||
      !sameRun(link.game, this.game)
    )
      return;
    this.store.writeKey(key, {
      ...link,
      leaseUntil: release ? 0 : Date.now() + WRITER_LEASE_MS,
    });
  }
  private hasOtherWriter(journal: MoveJournal<R>) {
    const link = this.store.readKey<LocalLink<R>>(
      this.linkKey(journal.meta.mode, journal.meta.state),
    );
    return !!(
      link?.journalId === journal.meta.id &&
      link.owner === journal.meta.owner &&
      sameRun(link.game, journal.meta.state) &&
      link.writer &&
      link.writer !== this.writer &&
      (link.leaseUntil ?? 0) > Date.now()
    );
  }
  private persistBinding() {
    if (!this.binding || this.stale) return false;
    const ok = this.store.writeKey(
      bindingKey(this.binding.owner, this.mode),
      this.binding,
    );
    if (!ok)
      this.state.notice =
        "This device is low on storage. Your game is still playable.";
    return ok;
  }
  private remember(journal: MoveJournal<R>) {
    this.outbox.set(journal.meta.id, journal);
    // Index contains IDs only, never a total-history array.
    const indexed = this.store.readKey<unknown>(outboxKey);
    const ids = new Set(this.outbox.keys());
    if (Array.isArray(indexed))
      for (const id of indexed) if (typeof id === "string") ids.add(id);
    if (!this.store.writeKey(outboxKey, [...ids])) {
      journal.meta.eligible = false;
      journal.persist();
      this.state.notice =
        "This device is low on storage. Some progress may not sync.";
    }
  }
  private capture(snapshot: SaveSnapshot<R>) {
    this.state.archive = this.store.archiveLocal(snapshot);
  }
  private adopt(
    snapshot: SaveSnapshot<R>,
    owner: string | null,
    journal: MoveJournal<R> | null = null,
  ) {
    const preserved = this.store.archiveLocal(
      this.store.snapshotOf(this.mode, this.game),
    );
    const losing = this.store.loadGame(
      this.rules.slot(snapshot.mode, snapshot.game.seed),
    );
    if (
      losing &&
      !sameRun(losing, this.game) &&
      !sameRun(losing, snapshot.game)
    )
      this.store.archiveLocal(
        this.store.snapshotOf(snapshot.mode, losing),
        preserved,
      );
    this.state.archive = preserved;
    this.touchLocal(true);
    this.mode = snapshot.mode;
    this.game = snapshot.game;
    this.localOwner = owner;
    this.journal = journal;
    if (journal) this.remember(journal);
    this.persistLocal();
    // Persist before asking React to replace, so an interrupted reload cannot
    // misidentify an account-owned board as a guest.
    if (
      !save(gameKey(this.rules.id, "session"), {
        mode: this.mode,
        seed: this.game.seed,
      }) ||
      !save(
        gameKey(
          this.rules.id,
          `game:${this.rules.slot(this.mode, this.game.seed)}`,
        ),
        this.game,
      )
    )
      throw new Error(
        "Couldn't save this game on the device. Your recovery copy is safe.",
      );
    this.options.replace(snapshot);
  }
  setOwner(owner: string | null) {
    if (owner === this.owner && this.seenOwner) return;
    this.seenOwner = true;
    this.owner = owner;
    this.generation++;
    this.binding = null;
    this.bootstrapped = false;
    this.retryAt = 0;
    this.failures = 0;
    this.state.records = null;
    this.state.rankedFinish = null;
    this.state.conflict = null;
    this.state.error = "";
    // Sign-out/account-switch never carries an owned board into a new identity.
    if (this.localOwner && this.localOwner !== owner) {
      const guest = this.store.readKey<SaveSnapshot<R>>(
        `automation:guest:${this.mode}`,
      );
      try {
        const snapshot =
          guest && this.store.validateSnapshot(guest)
            ? guest
            : this.store.snapshotOf(
                this.mode,
                this.rules.newRun(this.mode, this.game.seed),
              );
        this.adopt(snapshot, null);
        this.journal = this.journals.fresh(this.mode, this.game);
        this.persistLocal();
      } catch (error) {
        this.state.error = errorMessage(error);
        // Leave ownership intact on preservation failure: another account must
        // not be allowed to upload the previous player's remaining board.
      }
    }
    this.pruneJournals();
    this.state.syncState = owner ? "loading" : "off";
    this.emit();
  }
  recordMove(before: R, after: R, move: unknown) {
    if (!sameRun(this.game, before)) return;
    if (this.journal && !this.journal.append(before, after, move))
      this.state.notice =
        "Your game is safe to play, but its score can no longer be verified on this device.";
    this.game = after;
    this.selection++;
    this.persistLocal();
    if (this.binding && this.bootstrapped && this.localOwner === this.owner) {
      this.binding.local = this.store.snapshotOf(this.mode, after);
      this.persistBinding();
    }
    if (this.journal) this.remember(this.journal);
    if (this.owner && !this.state.conflict && !this.stale)
      this.state.syncState = "queued";
    this.emit();
  }
  transition(mode: string, game: R, resume: boolean) {
    this.touchLocal(true);
    if (this.journal) {
      if (this.game.over) this.journal.meta.ended = true;
      this.journal.persist();
      this.remember(this.journal);
    }
    const sameMode = mode === this.mode;
    const binding = this.binding;
    this.selection++;
    this.mode = mode;
    this.game = game;
    this.stale = false;
    this.binding = null;
    this.bootstrapped = false;
    this.state.conflict = null;
    this.state.error = "";
    this.retryAt = 0;
    if (resume) this.loadLocal();
    else {
      this.localOwner = null;
      this.journal = this.journals.fresh(mode, game);
      this.persistLocal();
    }
    if (this.journal) this.remember(this.journal);
    // A deliberate New Game by the currently linked owner is a local edit of
    // that mode's active save, not a request to re-adopt its old remote board.
    if (!resume && sameMode && binding?.owner === this.owner && this.owner) {
      this.binding = binding;
      this.localOwner = this.owner;
      this.binding.local = this.store.snapshotOf(mode, game);
      this.bootstrapped = true;
      this.claimJournal();
      this.persistLocal();
      this.persistBinding();
    }
    this.pruneJournals();
    this.state.syncState = this.owner ? "queued" : "off";
    this.emit();
  }
  markStale() {
    this.stale = true;
    this.generation++;
    this.bootstrapped = false;
    this.set({
      syncState: "queued",
      notice:
        "This game changed in another tab. Reopen it here to continue syncing.",
    });
  }
  canPersistLocal() {
    return !this.stale;
  }
  dispose() {
    this.touchLocal(true);
    this.live = false;
    this.generation++;
  }
  activate() {
    this.live = true;
  }
  needsWork() {
    return (
      !!this.owner &&
      !this.stale &&
      (this.state.conflict
        ? this.hasBackgroundWork()
        : !["saved", "off"].includes(this.state.syncState))
    );
  }
  private hasBackgroundWork() {
    return [...this.outbox.values()].some(
      (journal) =>
        journal !== this.journal &&
        journal.meta.owner === this.owner &&
        journal.meta.eligible &&
        !this.hasOtherWriter(journal) &&
        journal.meta.ended &&
        (journal.remaining > 0 ||
          !journal.meta.checkpoint ||
          !!journal.meta.pending),
    );
  }
  nextDelay() {
    const pending = this.journal?.remaining ?? 0;
    const urgent =
      this.game.over ||
      pending >= 16 ||
      [...this.outbox.values()].some(
        (journal) => journal.meta.ended && journal.remaining > 0,
      );
    return Math.max(urgent ? 900 : 3000, this.retryAt - Date.now());
  }
  retrySync() {
    this.retryAt = 0;
    this.failures = 0;
    return this.flush(true);
  }
  private claimJournal() {
    if (!this.owner || !this.journal) return;
    if (this.journal.meta.owner && this.journal.meta.owner !== this.owner) {
      this.journal = null;
      return;
    }
    this.journal.meta.owner = this.owner;
    this.journal.persist();
    this.remember(this.journal);
  }
  private async call<T>(
    owner: string,
    epoch: number,
    path: string,
    method = "GET",
    body?: unknown,
    current?: () => boolean,
  ): Promise<T> {
    const valid = () =>
      this.live &&
      this.owner === owner &&
      this.generation === epoch &&
      !this.stale;
    const execute = async () => {
      if (!valid()) throw new SupersededError();
      if (method !== "GET") {
        const session = await this.options.call<SocialSession>("session");
        if (session.user?.id !== owner || !valid()) throw new SupersededError();
      }
      // The browser writer lock may have waited behind another tab's ack.
      // Check at execution, not just when the cached packet was scheduled.
      if (current && !current()) throw new SupersededError();
      const result = await this.options.call<T>(path, method, body);
      if (!valid() || (current && !current())) throw new SupersededError();
      return result;
    };
    return method !== "GET" && this.options.lock
      ? this.options.lock(execute)
      : execute();
  }
  private async getCloud(
    owner: string,
    epoch: number,
    mode: string,
  ): Promise<CloudSave<R>> {
    const cloud = await this.call<CloudSave<R>>(
      owner,
      epoch,
      `save?mode=${mode}${this.query()}`,
    );
    if (!cloud || !Number.isSafeInteger(cloud.revision) || cloud.revision < 0)
      throw new Error("Couldn't read your saved game.");
    if (cloud.snapshot && !this.store.validateSnapshot(cloud.snapshot)) {
      const damaged = cloud.snapshot as SaveSnapshot<R>;
      const plain = this.store.snapshotOf(damaged.mode, damaged.game);
      if (!this.store.validateSnapshot(plain))
        throw new Error("Couldn't read your saved game.");
      cloud.snapshot = plain;
    }
    if (cloud.snapshot && cloud.snapshot.mode !== mode)
      throw new Error("Couldn't read your saved game.");
    return cloud;
  }
  private async remoteJournal(
    owner: string,
    epoch: number,
    snapshot: SaveSnapshot<R>,
  ) {
    if (!snapshot.checkpoint || !this.rules.isRanked(snapshot.mode))
      return null;
    const checkpoint = await this.call<PlayCheckpoint<R>>(
      owner,
      epoch,
      `play/checkpoint?runId=${encodeURIComponent(snapshot.checkpoint.runId)}`,
    );
    if (
      !validCheckpoint(
        this.rules,
        checkpoint,
        snapshot.mode,
        snapshot.game.seed,
      )
    )
      throw new Error("Couldn't read the saved game's progress.");
    // Cloud can lag behind a successful progress acknowledgement. Never replay
    // from the stale cloud board or upload it over a newer server checkpoint.
    if (
      checkpoint.revision < snapshot.checkpoint.revision ||
      checkpoint.state.moves < snapshot.game.moves
    )
      throw new Error("Couldn't read the saved game's progress.");
    if (
      checkpoint.revision === snapshot.checkpoint.revision &&
      !sameRun(checkpoint.state, snapshot.game)
    )
      throw new Error("Couldn't verify the saved game's progress.");
    return checkpoint;
  }
  private remoteSnapshot(remote: PlayCheckpoint<R>) {
    return this.store.snapshotOf(remote.mode, remote.state, {
      runId: remote.runId,
      revision: remote.revision,
      moves: remote.state.moves,
    });
  }
  private conflict(local: SaveSnapshot<R>, cloud: CloudSave<R>) {
    if (!cloud.snapshot)
      throw new Error("Your saved game changed. Please try again.");
    this.capture(local);
    this.capture(cloud.snapshot);
    if (!this.binding && this.owner)
      this.binding = {
        owner: this.owner,
        writer: this.writer,
        base: cloud,
        local,
        pending: null,
      };
    if (this.binding) {
      this.binding.base = cloud;
      this.binding.pending = null;
      this.persistBinding();
    }
    this.set({
      conflict: { local, remote: cloud.snapshot },
      syncState: "conflict",
      error: "Two copies of this game changed. Choose which one to continue.",
    });
  }
  private async acceptRemote(
    owner: string,
    epoch: number,
    cloud: CloudSave<R>,
    expectedSelection: number,
  ) {
    if (!cloud.snapshot) return;
    let checkpoint: PlayCheckpoint<R> | null = null;
    try {
      checkpoint = await this.remoteJournal(owner, epoch, cloud.snapshot);
    } catch (error) {
      if (error instanceof SupersededError) throw error;
      if (!(error instanceof SocialError && [404, 410].includes(error.status)))
        throw error;
      this.state.notice =
        "This saved game can continue, but its score can no longer be verified.";
    }
    if (this.selection !== expectedSelection) {
      this.conflict(this.store.snapshotOf(this.mode, this.game), cloud);
      return;
    }
    const journal = checkpoint
      ? this.journals.fromCheckpoint(owner, checkpoint)
      : null;
    const snapshot =
      journal?.snapshot() ??
      this.store.snapshotOf(cloud.snapshot.mode, cloud.snapshot.game);
    this.adopt(snapshot, owner, journal);
    this.binding = {
      owner,
      writer: this.writer,
      base: cloud,
      local: snapshot,
      pending: null,
    };
    this.bootstrapped = true;
    this.persistBinding();
    this.pruneJournals();
    this.set({
      syncState:
        equal(snapshot, cloud.snapshot) && !this.hasBackgroundWork()
          ? "saved"
          : "queued",
      conflict: null,
      error: "",
    });
  }
  private async bootstrap(owner: string, epoch: number) {
    const mode = this.mode;
    const selection = this.selection;
    const initial = this.store.snapshotOf(mode, this.game);
    const stored = this.store.readKey<Binding<R>>(bindingKey(owner, mode));
    const own =
      this.localOwner === owner &&
      stored?.owner === owner &&
      (equal(stored.local, initial) ||
        // Reloaded gameplay can advance before this debounced bootstrap starts.
        // Keep its existing link only when the same owner's valid journal
        // proves both the stored ancestor and the complete current board.
        (stored.local.mode === mode &&
          this.journal?.meta.owner === owner &&
          sameRun(this.journal.meta.state, initial.game) &&
          this.journal.contains(stored.local.game)));
    if (own) {
      this.binding = { ...stored, writer: this.writer };
      if (!this.persistBinding())
        throw new Error("Couldn't remember your save on this device.");
      // An ambiguous write must be retried before observing a newer remote CAS.
      const binding = this.binding;
      if (binding.pending) {
        const request = binding.pending;
        try {
          const result = await this.call<CloudSave<R>>(
            owner,
            epoch,
            `save?mode=${mode}${this.query()}`,
            "PUT",
            request,
          );
          if (this.mode !== mode) return;
          if (this.binding !== binding) return;
          binding.base = result;
          binding.pending = null;
          this.persistBinding();
        } catch (error) {
          if (!(error instanceof SocialError && error.status === 409))
            throw error;
          // CAS rejection is definitive; unlike an ambiguous timeout it is safe
          // to inspect and reconcile the other device's current save.
          if (this.binding !== binding || this.mode !== mode) return;
          binding.pending = null;
          this.persistBinding();
        }
      }
    }
    let cloud = await this.getCloud(owner, epoch, mode);
    if (this.mode !== mode || this.game.seed !== initial.game.seed) return;
    const local = this.store.snapshotOf(mode, this.game);
    const matchesRequest = (value: CloudSave<R>) =>
      !this.rules.isSeeded(mode) ||
      !value.snapshot ||
      value.snapshot.game.seed === local.game.seed;
    if (!own && cloud.snapshot && matchesRequest(cloud)) {
      // Re-fetch before replacing a guest. A move during either read still
      // requires an explicit choice, as does the same-seed Classic flow.
      cloud = await this.getCloud(owner, epoch, mode);
      if (this.mode !== mode || this.game.seed !== initial.game.seed) return;
      if (cloud.snapshot && matchesRequest(cloud)) {
        await this.acceptRemote(owner, epoch, cloud, selection);
        return;
      }
    }
    if (
      !matchesRequest(cloud) &&
      (!this.localOwner || this.localOwner === owner)
    ) {
      // A challenge URL is a deliberate selection. Keep the old
      // cloud board recoverable, then use its revision as the normal CAS base.
      this.capture(cloud.snapshot!);
      this.localOwner = owner;
      this.binding = {
        owner,
        writer: this.writer,
        base: cloud,
        local: this.store.snapshotOf(mode, this.game),
        pending: null,
      };
      this.bootstrapped = true;
      this.claimJournal();
      this.persistLocal();
      if (!this.persistBinding())
        throw new Error("Couldn't remember your save on this device.");
    } else if (own && this.binding) {
      const base = this.binding.base;
      if (cloud.revision !== base.revision && !equal(local, cloud.snapshot)) {
        if (equal(local, base.snapshot))
          await this.acceptRemote(owner, epoch, cloud, this.selection);
        else this.conflict(local, cloud);
        return;
      }
      this.binding.base = cloud;
      this.binding.local = local;
      this.bootstrapped = true;
      this.claimJournal();
      this.persistBinding();
      if (
        this.journal?.meta.checkpoint &&
        !this.journal.meta.pending &&
        this.journal.meta.eligible
      ) {
        await this.reconcileCheckpoint(owner, epoch);
        if (this.state.conflict) return;
      }
    } else if (!this.localOwner || this.localOwner === owner) {
      this.localOwner = owner;
      this.binding = {
        owner,
        writer: this.writer,
        base: cloud,
        local,
        pending: null,
      };
      this.bootstrapped = true;
      this.claimJournal();
      this.persistLocal();
      if (!this.persistBinding())
        throw new Error("Couldn't remember your save on this device.");
    } else {
      // The previous account's game remains local and is never implicitly sent.
      this.set({
        syncState: "off",
        notice: "Start a new game to save progress to this account.",
      });
      return;
    }
    this.set({ syncState: "queued", error: "" });
  }
  private async refreshRecords(owner: string, epoch: number) {
    // Unranked games have no account records to read.
    const { meta } = this.rules;
    if (!meta.rankedModes.length) return;
    const records = await this.call<AccountRecords>(
      owner,
      epoch,
      `records${this.query("?")}`,
    );
    if (!validRecords(meta, records))
      throw new Error("Couldn't read your records.");
    this.set({ records });
  }
  private disableJournal(journal: MoveJournal<R>) {
    journal.meta.eligible = false;
    journal.persist();
    this.state.notice =
      "Your saved game can continue, but its score can no longer be verified.";
    if (journal === this.journal) this.persistLocal();
  }
  /** Only called after the journal proved the server checkpoint is our branch.
   * This is an in-memory, single-event handoff; ranking reads never join sync. */
  private completed(journal: MoveJournal<R>, checkpoint: PlayCheckpoint<R>) {
    if (
      !checkpoint.completed ||
      !this.owner ||
      this.rules.isRetired(checkpoint.mode) ||
      journal.meta.owner !== this.owner ||
      this.state.rankedFinish?.runId === checkpoint.runId
    )
      return;
    this.set({
      rankedFinish: {
        runId: checkpoint.runId,
        owner: this.owner,
        mode: checkpoint.mode,
        seed: checkpoint.seed,
        score: checkpoint.state.score,
      },
    });
  }
  private acknowledge(journal: MoveJournal<R>, checkpoint: PlayCheckpoint<R>) {
    const wasCompleted = journal.meta.checkpoint?.completed;
    try {
      journal.acknowledge(checkpoint);
      if (!wasCompleted) this.completed(journal, checkpoint);
      return true;
    } catch {
      // A new server ID or regressed checkpoint cannot reconstruct compacted
      // history. Keep the ordinary board instead of retrying an impossible log.
      this.disableJournal(journal);
      return false;
    }
  }
  private async drain(owner: string, epoch: number, journal: MoveJournal<R>) {
    if (
      !journal.meta.eligible ||
      (journal.meta.checkpoint?.completed &&
        !journal.remaining &&
        !journal.meta.pending)
    )
      return;
    if (this.hasOtherWriter(journal)) return;
    if (!journal.matchesDisk()) {
      // A background tab may have acknowledged this exact tail while our lease
      // expired. Reuse its persisted packet/checkpoint, never our stale copy.
      const fresh = this.journals.load(journal.meta.id);
      if (
        !fresh ||
        fresh.meta.owner !== journal.meta.owner ||
        fresh.meta.mode !== journal.meta.mode ||
        !sameRun(fresh.meta.state, journal.meta.state)
      )
        throw new SupersededError();
      journal.meta = fresh.meta;
    }
    inFlightJournals.add(journal as unknown as MoveJournal<never>);
    try {
      await this.drainJournal(owner, epoch, journal);
    } catch (error) {
      if (
        error instanceof SocialError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 429 &&
        [
          "RUN_INVALID",
          "REPLAY_INVALID",
          "MUTATION_REUSED",
          "RUN_LIMIT",
          ...(error.status === 400 ? ["INVALID_BODY"] : []),
        ].includes(error.code)
      ) {
        // Definitive refusal is not an ambiguous packet: stop ranking this run
        // and allow the ordinary active save and unrelated outbox to proceed.
        this.disableJournal(journal);
      } else throw error;
    } finally {
      inFlightJournals.delete(journal as unknown as MoveJournal<never>);
    }
  }
  private async drainJournal(
    owner: string,
    epoch: number,
    journal: MoveJournal<R>,
  ) {
    if (
      !journal.meta.eligible ||
      (journal.meta.owner && journal.meta.owner !== owner)
    )
      return;
    if (!journal.meta.owner) {
      // Only the active adopted guest is enrollable; unrelated guest archives
      // and another account's terminal outbox never become this user's scores.
      if (journal !== this.journal || this.localOwner !== owner) return;
      journal.meta.owner = owner;
      journal.persist();
    }
    try {
      if (!journal.meta.checkpoint) {
        const checkpoint = await this.call<PlayCheckpoint<R>>(
          owner,
          epoch,
          "play/start",
          "POST",
          {
            clientRunId: journal.meta.id,
            mode: journal.meta.mode,
            seed: journal.meta.seed,
            rulesVersion: journal.meta.state.rulesVersion,
            ...(this.query() ? { game: this.rules.id } : {}),
          },
          () =>
            !journal.meta.checkpoint &&
            journal.matchesDisk() &&
            !this.hasOtherWriter(journal),
        );
        if (!this.acknowledge(journal, checkpoint)) return;
      }
      // Bound work per turn, not per game. Subsequent debounced ticks continue
      // draining arbitrary offline backlogs without a burst of >120 calls/min.
      let packet;
      try {
        packet = journal.packet();
      } catch {
        // Disk history damage is definitive, unlike a timeout or lock handoff.
        // Preserve the playable board and let the ordinary cloud CAS proceed.
        this.disableJournal(journal);
        return;
      }
      if (packet) {
        const checkpoint = await this.call<PlayCheckpoint<R>>(
          owner,
          epoch,
          "play/progress",
          "POST",
          packet,
          () =>
            journal.meta.pending === packet &&
            journal.matchesDisk() &&
            !this.hasOtherWriter(journal),
        );
        if (!this.acknowledge(journal, checkpoint)) return;
        if (checkpoint.completed) await this.refreshRecords(owner, epoch);
      }
    } catch (error) {
      if (!journal.matchesDisk()) throw new SupersededError();
      if (
        error instanceof SocialError &&
        ["PLAY_CONFLICT", "RUN_COMPLETED"].includes(error.code)
      ) {
        const runId = journal.meta.checkpoint?.runId;
        if (!runId) throw error;
        const remote = await this.call<PlayCheckpoint<R>>(
          owner,
          epoch,
          `play/checkpoint?runId=${encodeURIComponent(runId)}`,
        );
        if (!journal.matchesDisk() || this.hasOtherWriter(journal))
          throw new SupersededError();
        const wasCompleted = journal.meta.checkpoint?.completed;
        try {
          journal.acknowledge(remote);
          if (!wasCompleted) this.completed(journal, remote);
        } catch {
          this.disableJournal(journal);
          // A rejected old branch is not a conflict in the selected board.
          if (journal !== this.journal) return;
          if (
            !validCheckpoint(
              this.rules,
              remote,
              journal.meta.mode,
              journal.meta.seed,
            )
          )
            return;
          const selected = this.selection;
          const cloud = await this.getCloud(owner, epoch, this.mode);
          if (journal !== this.journal || selected !== this.selection) return;
          this.conflict(this.store.snapshotOf(this.mode, this.game), {
            ...cloud,
            snapshot: this.remoteSnapshot(remote),
          });
        }
        if (remote.completed) await this.refreshRecords(owner, epoch);
      } else if (
        error instanceof SocialError &&
        [404, 410].includes(error.status)
      ) {
        // Compacted logs cannot restart from seed. Preserve the ordinary game,
        // and never claim a score for missing history.
        if (journal.start === 0) {
          const previousId = journal.meta.id;
          journal.restart();
          this.outbox.delete(previousId);
          this.remember(journal);
          if (journal === this.journal) this.persistLocal();
          throw new SocialError(
            "Reconnecting your game. Your local progress is safe.",
          );
        }
        this.disableJournal(journal);
      } else throw error;
    }
  }
  private async upload(owner: string, epoch: number) {
    const binding = this.binding;
    if (
      !binding ||
      !this.bootstrapped ||
      this.localOwner !== owner ||
      this.state.conflict
    )
      return;
    if (
      !binding.pending &&
      this.journal?.meta.eligible &&
      this.journal.remaining
    )
      return;
    const mode = this.mode;
    const snapshot =
      this.journal?.snapshot() ?? this.store.snapshotOf(mode, this.game);
    if (
      !binding.pending &&
      equal(snapshot, binding.base.snapshot) &&
      JSON.stringify(snapshot.checkpoint ?? null) ===
        JSON.stringify(binding.base.snapshot?.checkpoint ?? null)
    ) {
      this.set({ syncState: "saved", error: "" });
      return;
    }
    if (!binding.pending) {
      binding.pending = {
        revision: binding.base.revision,
        mutationId: clientId(),
        snapshot,
      };
      if (!this.persistBinding()) {
        binding.pending = null;
        throw new Error(
          "Couldn't remember your pending save. Your game is still playable.",
        );
      }
    }
    const request = binding.pending;
    const disk = this.store.readKey<Binding<R>>(bindingKey(owner, mode));
    if (disk?.writer !== this.writer) {
      this.markStale();
      return;
    }
    try {
      const cloud = await this.call<CloudSave<R>>(
        owner,
        epoch,
        `save?mode=${mode}${this.query()}`,
        "PUT",
        request,
      );
      if (this.binding !== binding || this.mode !== mode) return;
      binding.base = cloud;
      binding.pending = null;
      this.persistBinding();
      this.set({
        syncState: equal(
          cloud.snapshot,
          this.store.snapshotOf(this.mode, this.game),
        )
          ? "saved"
          : "queued",
        error: "",
      });
    } catch (error) {
      if (error instanceof SocialError && error.code === "CHECKPOINT_STALE") {
        binding.pending = null;
        this.persistBinding();
        await this.reconcileCheckpoint(owner, epoch);
      } else if (error instanceof SocialError && error.status === 409) {
        const cloud = await this.getCloud(owner, epoch, mode);
        if (this.binding !== binding) return;
        binding.pending = null;
        if (equal(cloud.snapshot, this.store.snapshotOf(mode, this.game))) {
          binding.base = cloud;
          this.persistBinding();
          this.set({ syncState: "saved" });
        } else this.conflict(this.store.snapshotOf(mode, this.game), cloud);
      } else throw error;
    }
  }
  private async reconcileCheckpoint(owner: string, epoch: number) {
    const journal = this.journal;
    const checkpoint = journal?.meta.checkpoint;
    if (!journal || !checkpoint)
      throw new Error("Your saved game changed. Please try again.");
    let remote: PlayCheckpoint<R>;
    try {
      remote = await this.call<PlayCheckpoint<R>>(
        owner,
        epoch,
        `play/checkpoint?runId=${encodeURIComponent(checkpoint.runId)}`,
      );
    } catch (error) {
      if (!(error instanceof SocialError && [404, 410].includes(error.status)))
        throw error;
      if (journal !== this.journal) return;
      if (journal.start === 0) {
        const previousId = journal.meta.id;
        journal.restart();
        this.outbox.delete(previousId);
        this.remember(journal);
        this.persistLocal();
      } else this.disableJournal(journal);
      return;
    }
    if (
      !validCheckpoint(this.rules, remote, journal.meta.mode, journal.meta.seed)
    )
      throw new Error("Couldn't read your saved game's progress.");
    if (journal !== this.journal) return;
    if (
      remote.runId !== checkpoint.runId ||
      remote.clientRunId !== journal.meta.id ||
      remote.revision < checkpoint.revision ||
      remote.state.moves < checkpoint.state.moves
    ) {
      journal.meta.eligible = false;
      journal.persist();
      this.state.notice =
        "Your saved game can continue, but its score can no longer be verified.";
      return;
    }
    if (
      remote.revision === checkpoint.revision &&
      sameRun(remote.state, checkpoint.state)
    )
      return;
    if (!journal.remaining) {
      const selected = this.selection;
      const cloud = await this.getCloud(owner, epoch, this.mode);
      if (selected !== this.selection) {
        this.set({ syncState: "queued" });
        return;
      }
      const resumed = this.journals.fromCheckpoint(owner, remote);
      const snapshot = resumed.snapshot()!;
      this.adopt(snapshot, owner, resumed);
      this.binding = {
        owner,
        writer: this.writer,
        base: cloud,
        local: snapshot,
        pending: null,
      };
      this.bootstrapped = true;
      this.persistBinding();
      this.set({
        syncState: equal(snapshot, cloud.snapshot) ? "saved" : "queued",
        conflict: null,
        error: "",
      });
      if (remote.completed) await this.refreshRecords(owner, epoch);
    } else {
      const wasCompleted = journal.meta.checkpoint?.completed;
      try {
        journal.acknowledge(remote);
        if (!wasCompleted) this.completed(journal, remote);
        this.set({ syncState: "queued" });
      } catch {
        journal.meta.eligible = false;
        journal.persist();
        const cloud = await this.getCloud(owner, epoch, this.mode);
        // A cloud slot may still point at the shared ancestor. The remote choice
        // must show the actual authoritative branch, not that stale ancestor.
        this.conflict(this.store.snapshotOf(this.mode, this.game), {
          ...cloud,
          snapshot: this.remoteSnapshot(remote),
        });
      }
    }
  }
  flush(force = false): Promise<void> {
    if (this.busy) return this.busy;
    if (!this.live || this.stale) return Promise.resolve();
    this.touchLocal();
    this.pruneJournals();
    if (
      !this.owner ||
      !this.live ||
      this.stale ||
      (this.state.conflict && !this.hasBackgroundWork()) ||
      (!force && Date.now() < this.retryAt)
    )
      return Promise.resolve();
    if (!this.options.online()) {
      if (!this.state.conflict) this.set({ syncState: "queued" });
      return Promise.resolve();
    }
    const owner = this.owner;
    const epoch = this.generation;
    const queued = () => {
      if (!this.state.conflict) this.set({ syncState: "queued" });
    };
    this.busy = (async () => {
      try {
        if (!this.state.conflict) {
          this.set({
            syncState: this.bootstrapped ? "saving" : "loading",
            error: "",
          });
          if (!this.bootstrapped) await this.bootstrap(owner, epoch);
        }
        if (!this.live || this.owner !== owner || epoch !== this.generation)
          return;
        if (!this.state.records) await this.refreshRecords(owner, epoch);
        if (this.binding?.pending && !this.state.conflict) {
          await this.upload(owner, epoch);
          if (this.binding?.pending && !this.state.conflict) return;
        }
        // A fork pauses only the selected run's upload, not terminal games in
        // other modes. At most one successful progress batch per debounce tick.
        let progressed = false;
        for (const journal of this.outbox.values()) {
          if (
            journal.meta.owner !== owner ||
            !journal.meta.eligible ||
            this.hasOtherWriter(journal) ||
            (journal !== this.journal && !journal.meta.ended) ||
            (journal === this.journal && this.state.conflict)
          )
            continue;
          const hadWork = journal.remaining > 0 || !journal.meta.checkpoint;
          if (progressed && hadWork) {
            queued();
            return;
          }
          await this.drain(owner, epoch, journal);
          progressed ||= hadWork && journal.meta.eligible;
          if (journal.meta.eligible && journal.remaining) {
            queued();
            return;
          }
        }
        await this.upload(owner, epoch);
        this.failures = 0;
        this.retryAt = 0;
      } catch (error) {
        if (this.owner !== owner || this.generation !== epoch || !this.live)
          return;
        this.failures++;
        const quiet =
          error instanceof SocialError &&
          (error.status === 429 ||
            ["REPLAY_BUSY", "RUN_NOT_READY"].includes(error.code));
        const delay = Math.min(60_000, 1500 * 2 ** Math.min(this.failures, 5));
        this.retryAt =
          Date.now() +
          Math.max(
            delay,
            error instanceof SocialError ? (error.retryAfterMs ?? 0) : 0,
          );
        if (!this.state.conflict)
          this.set({
            syncState:
              quiet ||
              error instanceof SupersededError ||
              !this.options.online()
                ? "queued"
                : "error",
            error:
              quiet || error instanceof SupersededError
                ? ""
                : errorMessage(error),
          });
      } finally {
        this.busy = null;
        this.pruneJournals();
        this.emit();
      }
    })();
    return this.busy;
  }
  async keepLocal() {
    const conflict = this.state.conflict;
    if (!conflict || !this.owner || !this.binding) return;
    this.capture(conflict.remote);
    if (
      this.journal?.meta.checkpoint &&
      conflict.remote.checkpoint?.runId ===
        this.journal.meta.checkpoint.runId &&
      !this.journal.contains(conflict.remote.game)
    )
      this.disableJournal(this.journal);
    this.state.conflict = null;
    this.state.error = "";
    this.localOwner = this.owner;
    this.binding.local = this.store.snapshotOf(this.mode, this.game);
    this.binding.pending = null;
    this.bootstrapped = true;
    this.claimJournal();
    this.persistLocal();
    this.persistBinding();
    await this.retrySync();
  }
  async adoptRemote() {
    if (!this.state.conflict || !this.owner) return;
    const owner = this.owner;
    const epoch = this.generation;
    try {
      const cloud = await this.getCloud(owner, epoch, this.mode);
      await this.acceptRemote(owner, epoch, cloud, this.selection);
    } catch (error) {
      this.set({ error: errorMessage(error) });
    }
  }
}

/** All account mutations are serialized across this origin's tabs. */
export const syncLock = <T>(work: () => Promise<T>): Promise<T> =>
  navigator.locks ? navigator.locks.request("slop-sync", work) : work();

/** Stops a coordinator as soon as another tab takes over its game. */
export function watchOtherTabs<R extends BaseRun>(
  coordinator: GameAutomation<R>,
): () => void {
  const { id } = coordinator.rules;
  const storage = (event: StorageEvent) => {
    const slot = coordinator.rules.slot(
      coordinator.mode,
      coordinator.game.seed,
    );
    if (
      event.key === null ||
      event.key === SOCIAL_PREFIX + gameKey(id, `automation:local:${slot}`) ||
      event.key === STORAGE_PREFIX + gameKey(id, `game:${slot}`)
    )
      coordinator.markStale();
    if (!coordinator.owner) return;
    const binding = gameKey(
      id,
      bindingKey(coordinator.owner, coordinator.mode),
    );
    if (
      event.key === SOCIAL_PREFIX + binding &&
      readSocial<{ writer: string }>(binding)?.writer !== coordinator.writer
    )
      coordinator.markStale();
  };
  window.addEventListener("storage", storage);
  return () => window.removeEventListener("storage", storage);
}
