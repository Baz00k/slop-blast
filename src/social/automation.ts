import { newGame, type GameState } from "../game/engine";
import type {
  AccountRecords,
  CloudSave,
  PlayCheckpoint,
  ReplayMove,
  SaveSnapshot,
  SocialSession,
} from "../social-types";
import { SocialError, SupersededError, errorMessage } from "./client";
import { clientId } from "./id";
import { MoveJournal, validCheckpoint } from "./journal";
import {
  archiveLocal,
  localSlot,
  readSocial,
  sameGame,
  socialKeys,
  SOCIAL_PREFIX,
  validateSnapshot,
  writeSocial,
  type LocalArchive,
} from "./proof";
import { loadGame, save } from "../storage";
import type { RankedFinish } from "./rank-feedback";

type Mode = SaveSnapshot["mode"];
type PendingSave = {
  revision: number;
  mutationId: string;
  snapshot: SaveSnapshot;
};
type Binding = {
  owner: string;
  writer: string;
  base: CloudSave;
  local: SaveSnapshot;
  pending: PendingSave | null;
};
type LocalLink = {
  owner: string | null;
  journalId: string | null;
  game: GameState;
  writer?: string;
  leaseUntil?: number;
};
export type AutomationState = {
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
  conflict: { local: SaveSnapshot; remote: SaveSnapshot } | null;
  notice: string;
  error: string;
  archive: LocalArchive | null;
};
export type AutomationTransport = <T>(
  path: string,
  method?: string,
  body?: unknown,
) => Promise<T>;
export type AutomationOptions = {
  call: AutomationTransport;
  replace: (snapshot: SaveSnapshot) => void;
  changed: () => void;
  online: () => boolean;
  /** All mutations are serialized across same-origin tabs, including their identity read. */
  lock?: <T>(work: () => Promise<T>) => Promise<T>;
};
const ordinary = (mode: Mode, game: GameState): SaveSnapshot => ({
  version: 1,
  mode,
  game,
});
const equal = (a: SaveSnapshot | null, b: SaveSnapshot | null) =>
  !!a && !!b && a.mode === b.mode && sameGame(a.game, b.game);
const linkKey = (mode: Mode, game: GameState) =>
  `automation:local:${localSlot(mode, game.seed)}`;
const bindingKey = (owner: string, mode: Mode) =>
  `automation:binding:${owner}:${mode}`;
const outboxKey = "automation:outbox";
/** A cap on retained games, never on moves in the selected game. Overflow is
 * preserved as ordinary recovery copies before its ranking history is removed. */
export const MAX_JOURNAL_OUTBOX = 32;
const WRITER_LEASE_MS = 5 * 60_000;
// A transition (or another coordinator on this page) must not reclaim a packet
// while its request still owns the journal. Settlement runs pruning again.
const inFlightJournals = new Set<MoveJournal>();

/** Owns asynchronous side effects, not React or gameplay. Every operation captures
 * the owner generation; rotation preserves packets, account changes invalidate work.
 * All mutable logs live in request-sized disk segments, never in render state. */
export class GameAutomation {
  state: AutomationState = {
    rankedFinish: null,
    records: null,
    syncState: "off",
    conflict: null,
    notice: "",
    error: "",
    archive: null,
  };
  owner: string | null = null;
  mode: Mode;
  game: GameState;
  journal: MoveJournal | null = null;
  localOwner: string | null = null;
  writer = clientId();
  stale = false;
  private generation = 0;
  private selection = 0;
  private binding: Binding | null = null;
  private bootstrapped = false;
  private busy: Promise<void> | null = null;
  private live = true;
  private retryAt = 0;
  private failures = 0;
  private seenOwner = false;
  private outbox = new Map<string, MoveJournal>();
  constructor(
    mode: Mode,
    game: GameState,
    private options: AutomationOptions,
  ) {
    this.mode = mode;
    this.game = game;
    this.loadLocal();
    this.pruneJournals();
  }
  /** Refresh foreign journals before classifying links: another tab may have
   * appended or compacted since our previous sweep. Only our selected journal
   * and requests still in flight are allowed to keep their in-memory metadata. */
  private pruneJournals() {
    const protectedIds = new Set([...inFlightJournals].map((j) => j.meta.id));
    if (this.journal) protectedIds.add(this.journal.meta.id);
    const indexed = readSocial<unknown>(outboxKey);
    const ids = new Set(this.outbox.keys());
    if (Array.isArray(indexed))
      for (const id of indexed) if (typeof id === "string") ids.add(id);
    for (const id of ids) {
      if (protectedIds.has(id)) continue;
      const journal = MoveJournal.load(id);
      if (journal) this.outbox.set(id, journal);
      else this.outbox.delete(id);
    }
    const bindings = new Map<string, Binding>();
    for (const key of socialKeys("automation:binding:")) {
      const binding = readSocial<Binding>(key.slice(SOCIAL_PREFIX.length));
      if (
        binding &&
        typeof binding.owner === "string" &&
        validateSnapshot(binding.local) &&
        key === SOCIAL_PREFIX + bindingKey(binding.owner, binding.local.mode)
      )
        bindings.set(bindingKey(binding.owner, binding.local.mode), binding);
    }
    const active = new Set<string>();
    const liveWriters = new Set<string>();
    const links: { key: string; link: LocalLink }[] = [];
    for (const key of socialKeys("automation:local:")) {
      const link = readSocial<LocalLink>(key.slice(SOCIAL_PREFIX.length));
      if (!link || typeof link.journalId !== "string" || !link.game) continue;
      links.push({ key, link });
      for (const mode of ["classic", "daily"] as const) {
        if (key !== SOCIAL_PREFIX + linkKey(mode, link.game)) continue;
        let journal = this.outbox.get(link.journalId);
        if (!journal) {
          journal = MoveJournal.load(link.journalId) ?? undefined;
          if (journal) this.outbox.set(link.journalId, journal);
        }
        if (
          journal?.meta.owner === link.owner &&
          journal.meta.mode === mode &&
          (sameGame(journal.meta.state, link.game) ||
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
      for (const key of socialKeys("journal:")) {
        if (key.includes(":segment:")) continue;
        const meta = readSocial<MoveJournal["meta"]>(
          key.slice(SOCIAL_PREFIX.length),
        );
        if (
          !meta ||
          meta.owner !== binding.owner ||
          meta.checkpoint?.runId !== ref.runId
        )
          continue;
        const journal = this.outbox.get(meta.id) ?? MoveJournal.load(meta.id);
        if (
          journal &&
          journal.meta.mode === binding.local.mode &&
          (sameGame(journal.meta.state, binding.local.game) ||
            journal.contains(binding.local.game))
        ) {
          this.outbox.set(meta.id, journal);
          active.add(meta.id);
        }
      }
    }
    for (const journal of inFlightJournals)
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
        (sameGame(binding.local.game, journal.meta.state) ||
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
    // is released on navigation/disposal, so historical Daily links still fit
    // the same bound. As with in-flight requests, >32 live writers defer eviction.
    const overflow = [...this.outbox].filter(
      ([id]) => !protectedIds.has(id) && !liveWriters.has(id),
    );
    overflow.sort(([a], [b]) => Number(active.has(a)) - Number(active.has(b)));
    for (const [id, journal] of overflow) {
      if (this.outbox.size <= MAX_JOURNAL_OUTBOX) break;
      try {
        archiveLocal(ordinary(journal.meta.mode, journal.meta.state));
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
        writeSocial(key.slice(SOCIAL_PREFIX.length), {
          ...link,
          journalId: null,
        });
    // Includes corrupt metadata, interrupted writes, and IDs missing from the
    // index. Never touch ordinary game keys, another mode's board, or backups.
    for (const key of socialKeys("journal:")) {
      const suffix = key.slice(SOCIAL_PREFIX.length);
      const id = suffix.slice("journal:".length).split(":")[0]!;
      if (!this.outbox.has(id)) writeSocial(suffix, null);
    }
    writeSocial(outboxKey, [...this.outbox.keys()]);
  }
  updateOptions(options: AutomationOptions) {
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
    const local = readSocial<LocalLink>(linkKey(this.mode, this.game));
    const matches =
      local &&
      local.game?.seed === this.game.seed &&
      local.game.moves >= this.game.moves;
    // Even changed/corrupted metadata must never turn an owned board into a guest.
    this.localOwner = local?.game?.seed === this.game.seed ? local.owner : null;
    this.journal =
      matches && local.journalId
        ? MoveJournal.load(local.journalId, this.game)
        : null;
    if (!this.journal && !this.localOwner)
      this.journal = MoveJournal.fresh(this.mode, this.game);
    this.persistLocal();
  }
  private persistLocal() {
    if (this.stale) return;
    if (
      !writeSocial(linkKey(this.mode, this.game), {
        owner: this.localOwner,
        journalId: this.journal?.meta.id ?? null,
        game: this.game,
        writer: this.writer,
        leaseUntil: Date.now() + WRITER_LEASE_MS,
      } satisfies LocalLink)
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
      writeSocial(
        `automation:guest:${this.mode}`,
        ordinary(this.mode, this.game),
      );
  }
  private touchLocal(release = false) {
    const key = linkKey(this.mode, this.game);
    const link = readSocial<LocalLink>(key);
    if (
      this.stale ||
      link?.writer !== this.writer ||
      link.journalId !== (this.journal?.meta.id ?? null) ||
      link.owner !== this.localOwner ||
      !sameGame(link.game, this.game)
    )
      return;
    writeSocial(key, {
      ...link,
      leaseUntil: release ? 0 : Date.now() + WRITER_LEASE_MS,
    });
  }
  private hasOtherWriter(journal: MoveJournal) {
    const link = readSocial<LocalLink>(
      linkKey(journal.meta.mode, journal.meta.state),
    );
    return !!(
      link?.journalId === journal.meta.id &&
      link.owner === journal.meta.owner &&
      sameGame(link.game, journal.meta.state) &&
      link.writer &&
      link.writer !== this.writer &&
      (link.leaseUntil ?? 0) > Date.now()
    );
  }
  private persistBinding() {
    if (!this.binding || this.stale) return false;
    const ok = writeSocial(
      bindingKey(this.binding.owner, this.mode),
      this.binding,
    );
    if (!ok)
      this.state.notice =
        "This device is low on storage. Your game is still playable.";
    return ok;
  }
  private remember(journal: MoveJournal) {
    this.outbox.set(journal.meta.id, journal);
    // Index contains IDs only, never a total-history array.
    const indexed = readSocial<unknown>(outboxKey);
    const ids = new Set(this.outbox.keys());
    if (Array.isArray(indexed))
      for (const id of indexed) if (typeof id === "string") ids.add(id);
    if (!writeSocial(outboxKey, [...ids])) {
      journal.meta.eligible = false;
      journal.persist();
      this.state.notice =
        "This device is low on storage. Some progress may not sync.";
    }
  }
  private capture(snapshot: SaveSnapshot) {
    this.state.archive = archiveLocal(snapshot);
  }
  private adopt(
    snapshot: SaveSnapshot,
    owner: string | null,
    journal: MoveJournal | null = null,
  ) {
    const preserved = archiveLocal(ordinary(this.mode, this.game));
    const losing = loadGame(localSlot(snapshot.mode, snapshot.game.seed));
    if (
      losing &&
      !sameGame(losing, this.game) &&
      !sameGame(losing, snapshot.game)
    )
      archiveLocal(ordinary(snapshot.mode, losing), preserved);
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
      !save("session", { mode: this.mode, seed: this.game.seed }) ||
      !save(`game:${localSlot(this.mode, this.game.seed)}`, this.game)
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
      const guest = readSocial<SaveSnapshot>(`automation:guest:${this.mode}`);
      try {
        const snapshot =
          guest && validateSnapshot(guest)
            ? guest
            : ordinary(this.mode, newGame(this.game.seed));
        this.adopt(snapshot, null);
        this.journal = MoveJournal.fresh(this.mode, this.game);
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
  recordMove(before: GameState, after: GameState, move: ReplayMove) {
    if (!sameGame(this.game, before)) return;
    if (this.journal && !this.journal.append(before, after, move))
      this.state.notice =
        "Your game is safe to play, but its score can no longer be verified on this device.";
    this.game = after;
    this.selection++;
    this.persistLocal();
    if (this.binding && this.bootstrapped && this.localOwner === this.owner) {
      this.binding.local = ordinary(this.mode, after);
      this.persistBinding();
    }
    if (this.journal) this.remember(this.journal);
    if (this.owner && !this.state.conflict && !this.stale)
      this.state.syncState = "queued";
    this.emit();
  }
  transition(mode: Mode, game: GameState, resume: boolean) {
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
      this.journal = MoveJournal.fresh(mode, game);
      this.persistLocal();
    }
    if (this.journal) this.remember(this.journal);
    // A deliberate New Game by the currently linked owner is a local edit of
    // that mode's active save, not a request to re-adopt its old remote board.
    if (!resume && sameMode && binding?.owner === this.owner && this.owner) {
      this.binding = binding;
      this.localOwner = this.owner;
      this.binding.local = ordinary(mode, game);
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
    mode: Mode,
  ): Promise<CloudSave> {
    const cloud = await this.call<CloudSave>(owner, epoch, `save?mode=${mode}`);
    if (!cloud || !Number.isSafeInteger(cloud.revision) || cloud.revision < 0)
      throw new Error("Couldn't read your saved game.");
    if (cloud.snapshot && !validateSnapshot(cloud.snapshot)) {
      const damaged = cloud.snapshot as SaveSnapshot;
      const plain = ordinary(damaged.mode, damaged.game);
      if (!validateSnapshot(plain))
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
    snapshot: SaveSnapshot,
  ) {
    if (!snapshot.checkpoint || snapshot.mode === "challenge") return null;
    const checkpoint = await this.call<PlayCheckpoint>(
      owner,
      epoch,
      `play/checkpoint?runId=${encodeURIComponent(snapshot.checkpoint.runId)}`,
    );
    if (!validCheckpoint(checkpoint, snapshot.mode, snapshot.game.seed))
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
      !sameGame(checkpoint.state, snapshot.game)
    )
      throw new Error("Couldn't verify the saved game's progress.");
    return checkpoint;
  }
  private conflict(local: SaveSnapshot, cloud: CloudSave) {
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
    cloud: CloudSave,
    expectedSelection: number,
  ) {
    if (!cloud.snapshot) return;
    let checkpoint: PlayCheckpoint | null = null;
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
      this.conflict(ordinary(this.mode, this.game), cloud);
      return;
    }
    const journal = checkpoint
      ? MoveJournal.fromCheckpoint(owner, checkpoint)
      : null;
    const snapshot =
      journal?.snapshot() ?? ordinary(cloud.snapshot.mode, cloud.snapshot.game);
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
    const initial = ordinary(mode, this.game);
    const stored = readSocial<Binding>(bindingKey(owner, mode));
    const own =
      this.localOwner === owner &&
      stored?.owner === owner &&
      (equal(stored.local, initial) ||
        // Reloaded gameplay can advance before this debounced bootstrap starts.
        // Keep its existing link only when the same owner's valid journal
        // proves both the stored ancestor and the complete current board.
        (stored.local.mode === mode &&
          this.journal?.meta.owner === owner &&
          sameGame(this.journal.meta.state, initial.game) &&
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
          const result = await this.call<CloudSave>(
            owner,
            epoch,
            `save?mode=${mode}`,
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
    const local = ordinary(mode, this.game);
    const matchesRequest = (value: CloudSave) =>
      mode === "classic" ||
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
      // Daily dates and challenge URLs are deliberate selections. Keep the old
      // cloud board recoverable, then use its revision as the normal CAS base.
      this.capture(cloud.snapshot!);
      this.localOwner = owner;
      this.binding = {
        owner,
        writer: this.writer,
        base: cloud,
        local: ordinary(mode, this.game),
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
    const records = await this.call<AccountRecords>(owner, epoch, "records");
    if (
      ![records.best, records.games, records.lines, records.combo].every(
        (value) => Number.isSafeInteger(value) && value >= 0,
      )
    )
      throw new Error("Couldn't read your records.");
    this.set({ records });
  }
  private disableJournal(journal: MoveJournal) {
    journal.meta.eligible = false;
    journal.persist();
    this.state.notice =
      "Your saved game can continue, but its score can no longer be verified.";
    if (journal === this.journal) this.persistLocal();
  }
  /** Only called after the journal proved the server checkpoint is our branch.
   * This is an in-memory, single-event handoff; ranking reads never join sync. */
  private completed(journal: MoveJournal, checkpoint: PlayCheckpoint) {
    if (
      !checkpoint.completed ||
      !this.owner ||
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
  private acknowledge(journal: MoveJournal, checkpoint: PlayCheckpoint) {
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
  private async drain(owner: string, epoch: number, journal: MoveJournal) {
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
      const fresh = MoveJournal.load(journal.meta.id);
      if (
        !fresh ||
        fresh.meta.owner !== journal.meta.owner ||
        fresh.meta.mode !== journal.meta.mode ||
        !sameGame(fresh.meta.state, journal.meta.state)
      )
        throw new SupersededError();
      journal.meta = fresh.meta;
    }
    inFlightJournals.add(journal);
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
      inFlightJournals.delete(journal);
    }
  }
  private async drainJournal(
    owner: string,
    epoch: number,
    journal: MoveJournal,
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
        const checkpoint = await this.call<PlayCheckpoint>(
          owner,
          epoch,
          "play/start",
          "POST",
          {
            clientRunId: journal.meta.id,
            mode: journal.meta.mode,
            seed: journal.meta.seed,
            rulesVersion: journal.meta.state.rulesVersion,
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
        const checkpoint = await this.call<PlayCheckpoint>(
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
        const remote = await this.call<PlayCheckpoint>(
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
          if (!validCheckpoint(remote, journal.meta.mode, journal.meta.seed))
            return;
          const selected = this.selection;
          const cloud = await this.getCloud(owner, epoch, this.mode);
          if (journal !== this.journal || selected !== this.selection) return;
          this.conflict(ordinary(this.mode, this.game), {
            ...cloud,
            snapshot: {
              version: 1,
              mode: remote.mode,
              game: remote.state,
              checkpoint: {
                runId: remote.runId,
                revision: remote.revision,
                moves: remote.state.moves,
              },
            },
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
    const snapshot = this.journal?.snapshot() ?? ordinary(mode, this.game);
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
    const disk = readSocial<Binding>(bindingKey(owner, mode));
    if (disk?.writer !== this.writer) {
      this.markStale();
      return;
    }
    try {
      const cloud = await this.call<CloudSave>(
        owner,
        epoch,
        `save?mode=${mode}`,
        "PUT",
        request,
      );
      if (this.binding !== binding || this.mode !== mode) return;
      binding.base = cloud;
      binding.pending = null;
      this.persistBinding();
      this.set({
        syncState: equal(cloud.snapshot, ordinary(this.mode, this.game))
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
        if (equal(cloud.snapshot, ordinary(mode, this.game))) {
          binding.base = cloud;
          this.persistBinding();
          this.set({ syncState: "saved" });
        } else this.conflict(ordinary(mode, this.game), cloud);
      } else throw error;
    }
  }
  private async reconcileCheckpoint(owner: string, epoch: number) {
    const journal = this.journal;
    const checkpoint = journal?.meta.checkpoint;
    if (!journal || !checkpoint)
      throw new Error("Your saved game changed. Please try again.");
    let remote: PlayCheckpoint;
    try {
      remote = await this.call<PlayCheckpoint>(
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
    if (!validCheckpoint(remote, journal.meta.mode, journal.meta.seed))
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
      sameGame(remote.state, checkpoint.state)
    )
      return;
    if (!journal.remaining) {
      const selected = this.selection;
      const cloud = await this.getCloud(owner, epoch, this.mode);
      if (selected !== this.selection) {
        this.set({ syncState: "queued" });
        return;
      }
      const resumed = MoveJournal.fromCheckpoint(owner, remote);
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
        this.conflict(ordinary(this.mode, this.game), {
          ...cloud,
          snapshot: {
            version: 1,
            mode: remote.mode,
            game: remote.state,
            checkpoint: {
              runId: remote.runId,
              revision: remote.revision,
              moves: remote.state.moves,
            },
          },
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
    this.binding.local = ordinary(this.mode, this.game);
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
