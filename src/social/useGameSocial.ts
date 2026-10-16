import { useCallback, useEffect, useRef, useState } from "react";
import { newGame, type GameState } from "../game/engine";
import { MAX_REPLAY_MOVES, verifyReplay } from "../game/replay";
import { loadGame, save, STORAGE_PREFIX } from "../storage";
import type {
  CloudSave,
  RankedRun,
  ReplayMove,
  SaveSnapshot,
  SocialSession,
} from "../social-types";
import type { AccountController } from "./useAccount";
import { clientId } from "./id";
import { SocialError, SupersededError, errorMessage } from "./client";
import {
  SOCIAL_PREFIX,
  appendProof,
  archiveLocal,
  gameSlot,
  loadProof,
  localSlot,
  persistProof,
  pruneProofs,
  submittedScoreNotice,
  readSocial,
  sameGame,
  snapshotFor,
  validateSnapshot,
  writeSocial,
  type LocalArchive,
  type OwnedProof,
} from "./proof";

type Binding = { owner: string; writer: string; seed: number };
type SyncState =
  | "off"
  | "loading"
  | "ready"
  | "saving"
  | "saved"
  | "queued"
  | "conflict"
  | "error";
export function useGameSocial(
  account: AccountController,
  mode: SaveSnapshot["mode"],
  game: GameState,
  replaceGame: (snapshot: SaveSnapshot) => void,
) {
  const [proof, setProof] = useState<OwnedProof | null>(() =>
    loadProof(mode, game),
  );
  const proofRef = useRef(proof);
  const [rankNotice, setRankNotice] = useState(() =>
    !proof && readSocial(`proof:${gameSlot(mode, game.seed)}`)
      ? "Saved ranked proof could not be verified. Your game is safe and continues unranked."
      : "",
  );
  const [submitted, setSubmitted] = useState("");
  const [cloud, setCloud] = useState<CloudSave | null>(null);
  const cloudRef = useRef(cloud);
  const [syncState, setSyncState] = useState<SyncState>("off");
  const [syncError, setSyncError] = useState("");
  const [archive, setArchive] = useState<LocalArchive | null>(null);
  const [tick, setTick] = useState(0);
  const current = useRef({ mode, game });
  current.current = { mode, game };
  const userId = account.session?.user?.id ?? null;
  const identity = useRef(userId);
  identity.current = userId;
  const generation = useRef(0);
  const [writerId] = useState(clientId);
  const writer = useRef(writerId);
  const link = useRef<{ owner: string; slot: string } | null>(null);
  const writing = useRef(false);
  const cloudReadSerial = useRef(0);
  const conflict = useRef(false);
  const pending = useRef<{
    owner: string;
    epoch: number;
    selected: { mode: SaveSnapshot["mode"]; game: GameState };
    snapshot: SaveSnapshot;
    revision: number;
    mutationId: string;
  } | null>(null);
  const localStale = useRef(false);
  const lastSynced = useRef<GameState | null>(null);
  const mounted = useRef(true);
  const replaceRef = useRef(replaceGame);
  replaceRef.current = replaceGame;
  const proofKey = (m: SaveSnapshot["mode"], g: GameState) =>
    `proof:${gameSlot(m, g.seed)}`;
  const bindingKey = (m: SaveSnapshot["mode"], g: GameState) =>
    `binding:${localSlot(m, g.seed)}`;
  const updateProof = useCallback((next: OwnedProof | null) => {
    proofRef.current = next;
    setProof(next);
  }, []);
  const pause = useCallback((message = "") => {
    link.current = null;
    generation.current++;
    pending.current = null;
    conflict.current = false;
    setSyncState("off");
    setSyncError(message);
  }, []);
  const recordMove = useCallback(
    (before: GameState, after: GameState, move: ReplayMove) => {
      const previous = proofRef.current;
      const next = appendProof(
        previous,
        current.current.mode,
        before,
        after,
        move,
      );
      if (previous && !next) {
        writeSocial(proofKey(current.current.mode, before), null);
        setRankNotice(
          before.moves >= MAX_REPLAY_MOVES
            ? `This run passed the ${MAX_REPLAY_MOVES.toLocaleString()}-move ranked log limit. Keep playing endlessly; this run is now unranked.`
            : "Ranked proof is no longer available. This game continues locally without score submission.",
        );
      }
      if (next && !localStale.current && !persistProof(next))
        setRankNotice(
          "Ranked proof couldn't be saved on this device. Keep this tab open to finish the run.",
        );
      updateProof(next);
      current.current = { mode: current.current.mode, game: after };
    },
    [updateProof],
  );
  const transition = useCallback(
    (nextMode: SaveSnapshot["mode"], next: GameState, resume: boolean) => {
      // Mode/reset/import transitions never inherit a proof or cloud ownership by seed alone.
      pause();
      localStale.current = false;
      lastSynced.current = null;
      const owned = resume ? loadProof(nextMode, next) : null;
      if (nextMode === "classic") {
        const previous = loadGame("classic");
        if (previous && previous.seed !== next.seed)
          writeSocial(proofKey("classic", previous), null);
      }
      if (!resume) writeSocial(proofKey(nextMode, next), null);
      updateProof(owned);
      setRankNotice("");
      setSubmitted("");
      current.current = { mode: nextMode, game: next };
    },
    [pause, updateProof],
  );
  const captureLocal = useCallback(() => {
    const value = current.current;
    const saved = archiveLocal(
      snapshotFor(
        value.mode,
        value.game,
        proofRef.current,
        proofRef.current?.owner ?? "",
      ),
    );
    setArchive(saved);
    return saved;
  }, []);
  const replaceSafely = useCallback(
    (snapshot: SaveSnapshot) => {
      const preserved = captureLocal();
      // Classic has one legacy storage slot. Also preserve a different stored target
      // when switching from Daily/Challenge to a ranked/cloud Classic run.
      const losing = loadGame(localSlot(snapshot.mode, snapshot.game.seed));
      if (
        losing &&
        !sameGame(losing, current.current.game) &&
        !sameGame(losing, snapshot.game)
      )
        archiveLocal(
          { version: 1, mode: snapshot.mode, game: losing },
          preserved,
        );
      if (
        snapshot.mode === "classic" &&
        losing &&
        losing.seed !== snapshot.game.seed
      )
        writeSocial(proofKey("classic", losing), null);
      localStale.current = false;
      current.current = { mode: snapshot.mode, game: snapshot.game };
      replaceRef.current(snapshot);
    },
    [captureLocal],
  );
  const claim = useCallback((owner: string) => {
    const { mode, game } = current.current;
    if (
      !writeSocial(bindingKey(mode, game), {
        owner,
        writer: writer.current,
        seed: game.seed,
      } satisfies Binding) ||
      !writeSocial(`consent:${owner}`, true)
    )
      throw new SocialError(
        "Cloud consent couldn't be saved. Check browser storage; local play still works.",
      );
    if (
      !save("session", { mode, seed: game.seed }) ||
      !save(`game:${localSlot(mode, game.seed)}`, game)
    )
      throw new SocialError(
        "Couldn't save the chosen local game. Export your progress and check browser storage before syncing.",
      );
    localStale.current = false;
    link.current = { owner, slot: gameSlot(mode, game.seed) };
  }, []);
  const reconcileProof = useCallback(
    (sent: SaveSnapshot, acknowledged: SaveSnapshot | null) => {
      const owned = proofRef.current;
      if (
        sent.proof &&
        acknowledged &&
        !acknowledged.proof &&
        sent.mode === acknowledged.mode &&
        sameGame(sent.game, acknowledged.game) &&
        owned?.proof.runId === sent.proof.runId
      ) {
        writeSocial(`proof:${gameSlot(owned.mode, owned.seed)}`, null);
        updateProof(null);
        setRankNotice(
          "The server no longer accepts this ranking proof (it may have expired). Your board is safe and continues unranked; cloud saving stays on.",
        );
      }
    },
    [updateProof],
  );
  const getCloud = useCallback(async () => {
    const result = await account.call<CloudSave>("save");
    if (!Number.isSafeInteger(result.revision) || result.revision < 0)
      throw new SocialError(
        "The cloud save couldn't be validated. Your local game hasn't changed.",
      );
    if (result.snapshot !== null && !validateSnapshot(result.snapshot)) {
      // A damaged/expired ranking log must not make a valid ordinary game
      // unrecoverable. Never promote that proof to a ranked score.
      const unranked = { ...(result.snapshot as SaveSnapshot) };
      delete unranked.proof;
      if (!validateSnapshot(unranked))
        throw new SocialError(
          "The cloud game couldn't be validated. Your local game hasn't changed.",
        );
      result.snapshot = unranked;
      setRankNotice(
        "The cloud ranking proof couldn't be verified. The game can still resume unranked.",
      );
    }
    return result;
  }, [account.call]);
  const loadCloud = useCallback(async () => {
    if (writing.current) return;
    const epoch = generation.current;
    const serial = ++cloudReadSerial.current;
    const previous = cloudRef.current;
    // Reading a remote copy never resolves a conflict or grants consent.
    // In particular, opening this panel after a background 409 must preserve it.
    if (!conflict.current) setSyncState("loading");
    try {
      const result = await getCloud();
      if (
        epoch !== generation.current ||
        !mounted.current ||
        serial !== cloudReadSerial.current
      )
        return;
      if (link.current && previous && result.revision !== previous.revision) {
        link.current = null;
        pending.current = null;
        conflict.current = true;
        setSyncError(
          "Two copies changed. Neither was overwritten. Review both copies, then choose a game to keep.",
        );
      }
      if (previous?.snapshot && link.current)
        reconcileProof(previous.snapshot, result.snapshot);
      cloudRef.current = result;
      setCloud(result);
      setSyncState(
        conflict.current ? "conflict" : link.current ? "saved" : "ready",
      );
    } catch (error) {
      if (
        epoch === generation.current &&
        mounted.current &&
        serial === cloudReadSerial.current
      ) {
        if (error instanceof SupersededError) {
          setSyncState(
            conflict.current ? "conflict" : link.current ? "queued" : "ready",
          );
          return;
        }
        setSyncState(conflict.current ? "conflict" : "error");
        if (!conflict.current)
          setSyncError(
            errorMessage(error) ||
              "Cloud refresh paused. Refresh Account and try again; your local game is safe.",
          );
      }
    }
  }, [getCloud, reconcileProof]);
  const send = useCallback(
    async (explicit = false) => {
      if (writing.current) {
        if (explicit)
          throw new SocialError(
            "A save is already in progress. Wait for it to finish before choosing another copy.",
          );
        return;
      }
      const owner = identity.current;
      const linked = link.current;
      if (!owner || !linked || linked.owner !== owner || !cloudRef.current)
        return;
      if (!navigator.onLine) {
        setSyncState("queued");
        return;
      }
      const epoch = generation.current;
      if (
        linked.slot !==
        gameSlot(current.current.mode, current.current.game.seed)
      )
        return;
      if (
        !pending.current ||
        pending.current.owner !== owner ||
        pending.current.epoch !== epoch
      ) {
        pending.current = {
          owner,
          epoch,
          selected: current.current,
          snapshot: snapshotFor(
            current.current.mode,
            current.current.game,
            proofRef.current,
            owner,
          ),
          revision: cloudRef.current.revision,
          mutationId: clientId(),
        };
      }
      // A timed-out request might have committed. Retry its exact payload and UUID
      // before sending a newer game, so the backend's idempotency record can answer.
      const { selected, snapshot, revision, mutationId } = pending.current;
      writing.current = true;
      setSyncState("saving");
      setSyncError("");
      const valid = () =>
        mounted.current &&
        epoch === generation.current &&
        identity.current === owner &&
        link.current === linked;
      try {
        const execute = async () => {
          if (!valid()) throw new SupersededError();
          const binding = readSocial<Binding>(
            bindingKey(selected.mode, selected.game),
          );
          if (
            !binding ||
            binding.owner !== owner ||
            binding.writer !== writer.current ||
            binding.seed !== selected.game.seed
          )
            throw new SocialError(
              "Another tab owns this local save. Cloud saving is paused; choose a copy to continue.",
              409,
              "LOCAL_OWNERSHIP_CHANGED",
            );
          // Cookies are shared across tabs; confirm the server identity inside the
          // write lock rather than trusting this tab's possibly-stale account UI.
          const session = await account.call<SocialSession>("session");
          if (session.user?.id !== owner || !valid())
            throw new SocialError(
              "The signed-in account changed. Choose a cloud save again before uploading.",
            );
          return await account.call<CloudSave>("save", "PUT", {
            revision,
            mutationId,
            snapshot,
          });
        };
        const result = navigator.locks
          ? await navigator.locks.request("slop-sync", execute)
          : await execute();
        if (!valid()) return;
        reconcileProof(snapshot, result.snapshot);
        cloudRef.current = result;
        setCloud(result);
        lastSynced.current = selected.game;
        pending.current = null;
        conflict.current = false;
        setSyncState("saved");
        writeSocial("cloud-event", {
          owner,
          writer: writer.current,
          revision: result.revision,
          nonce: clientId(),
        });
      } catch (error) {
        if (!valid()) return;
        if (error instanceof SupersededError) {
          // Same owner, different token: preserve the exact pending CAS body/UUID.
          // Account calls wait for the replacement session, and the debounced
          // autosave retries once it is ready. Identity changes fail valid().
          setSyncState("queued");
          setSyncError("");
          return;
        }
        if (
          error instanceof SocialError &&
          (error.status === 409 || error.code === "SAVE_CONFLICT")
        ) {
          link.current = null;
          pending.current = null;
          conflict.current = true;
          setSyncState("conflict");
          setSyncError(
            "Two copies changed. Neither was overwritten. Review the cloud copy, then choose which game to keep.",
          );
          try {
            const remote = await getCloud();
            if (epoch === generation.current) {
              cloudRef.current = remote;
              setCloud(remote);
            }
          } catch {
            /* Keep previous cloud summary and offer refresh. */
          }
        } else {
          setSyncState(navigator.onLine ? "error" : "queued");
          setSyncError(
            errorMessage(error) ||
              "Cloud saving paused. Retry the pending save; your local game is safe.",
          );
        }
        if (explicit) throw error;
      } finally {
        writing.current = false;
        if (mounted.current) setTick((value) => value + 1);
      }
    },
    [account.call, getCloud, reconcileProof],
  );
  const uploadLocal = useCallback(
    () =>
      account.run("Saving this device's game…", async () => {
        if (writing.current)
          throw new SocialError("Wait for the current cloud save to finish.");
        const owner = identity.current;
        if (!owner || !cloudRef.current)
          throw new SocialError("Load the cloud save before choosing a copy.");
        if (cloudRef.current.snapshot)
          setArchive(archiveLocal(cloudRef.current.snapshot));
        generation.current++;
        pending.current = null;
        conflict.current = false;
        claim(owner);
        await send(true);
      }),
    [account.run, claim, send],
  );
  const resumeCloud = useCallback(
    () =>
      account.run("Resuming cloud game…", async () => {
        if (writing.current)
          throw new SocialError("Wait for the current cloud save to finish.");
        const owner = identity.current;
        const remote = cloudRef.current;
        if (!owner || !remote?.snapshot)
          throw new SocialError("There isn't a cloud game to resume yet.");
        generation.current++;
        pending.current = null;
        conflict.current = false;
        replaceSafely(remote.snapshot);
        const owned: OwnedProof | null = remote.snapshot.proof
          ? {
              owner,
              mode: remote.snapshot.mode,
              seed: remote.snapshot.game.seed,
              proof: remote.snapshot.proof,
            }
          : null;
        updateProof(owned);
        if (owned) persistProof(owned);
        else
          writeSocial(
            proofKey(remote.snapshot.mode, remote.snapshot.game),
            null,
          );
        claim(owner);
        lastSynced.current = remote.snapshot.game;
        setRankNotice("");
        setSubmitted("");
        setSyncError("");
        setSyncState("saved");
      }),
    [account.run, replaceSafely, updateProof, claim],
  );
  const startRanked = useCallback(
    (rankedMode: "classic" | "daily") =>
      account.run("Preparing ranked game…", async () => {
        const owner = identity.current;
        const epoch = generation.current;
        const startingGame = current.current.game;
        if (!owner) throw new SocialError("Sign in to start a ranked game.");
        const run = await account.call<RankedRun>("runs", "POST", {
          mode: rankedMode,
        });
        if (
          epoch !== generation.current ||
          current.current.game !== startingGame ||
          identity.current !== owner
        )
          throw new SocialError(
            "Your game changed while the ranked run was prepared. Start it again when you're ready.",
          );
        if (
          run.mode !== rankedMode ||
          run.rulesVersion !== 3 ||
          !Number.isInteger(run.seed) ||
          run.seed < 0 ||
          run.seed > 0xffffffff ||
          typeof run.id !== "string"
        )
          throw new SocialError(
            "The ranked run wasn't valid. Your game is unchanged.",
          );
        const next = newGame(run.seed);
        replaceSafely({ version: 1, mode: rankedMode, game: next });
        pause();
        const owned: OwnedProof = {
          owner,
          mode: rankedMode,
          seed: run.seed,
          proof: { runId: run.id, moves: [] },
          expiresAt: run.expiresAt,
        };
        updateProof(owned);
        if (!persistProof(owned))
          setRankNotice(
            "Ranked proof couldn't be saved on this device. Keep this tab open to finish.",
          );
        else
          setRankNotice(
            "Ranked run started. Your score is only submitted when you choose Submit after game over.",
          );
        setSubmitted("");
        account.setNotice("Ranked game ready. Close this panel to play.");
      }),
    [
      account.call,
      account.run,
      account.setNotice,
      replaceSafely,
      pause,
      updateProof,
    ],
  );
  const continueUnranked = useCallback(() => {
    const { mode, game } = current.current;
    pause();
    updateProof(null);
    writeSocial(proofKey(mode, game), null);
    setRankNotice(
      "This game is now unranked. Your board is unchanged; choose it in Cloud to save without a ranking log.",
    );
  }, [pause, updateProof]);
  const submitScore = useCallback(
    () =>
      account.run("Verifying score…", async () => {
        const owned = proofRef.current;
        const { mode, game } = current.current;
        const owner = identity.current;
        if (
          !owner ||
          !owned ||
          owned.owner !== owner ||
          owned.mode !== mode ||
          owned.seed !== game.seed ||
          !game.over
        )
          throw new SocialError(
            "Only your own finished ranked run can be submitted.",
          );
        // Never trust an arbitrary saved board; verify the complete log again at submission.
        if (!sameGame(game, verifyReplay(game.seed, owned.proof.moves)))
          throw new SocialError(
            "The move log no longer matches this game. It cannot be submitted.",
          );
        const epoch = generation.current;
        const result = await account.call<{ ok: true; score: number }>(
          "scores",
          "POST",
          owned.proof,
        );
        if (
          epoch !== generation.current ||
          identity.current !== owner ||
          current.current.game !== game
        )
          return;
        setSubmitted(owned.proof.runId);
        writeSocial(proofKey(mode, game), null);
        updateProof(null);
        setRankNotice(submittedScoreNotice(mode, game.seed, result.score));
      }),
    [account.run, account.call, updateProof],
  );
  useEffect(() => {
    const previous = userId;
    generation.current++;
    link.current = null;
    cloudRef.current = null;
    pending.current = null;
    conflict.current = false;
    setCloud(null);
    setSyncState("off");
    setSyncError("");
    lastSynced.current = null;
    return () => {
      generation.current++;
      link.current = null;
      // Clearing binding is separate from the legacy save namespace, and does
      // not remove game/proof data. A new login always requires an explicit choice.
      if (previous) {
        try {
          const keys = Array.from({ length: localStorage.length }, (_, index) =>
            localStorage.key(index),
          );
          for (const key of keys)
            if (key?.startsWith(`${SOCIAL_PREFIX}binding:`)) {
              const value = JSON.parse(
                localStorage.getItem(key) ?? "null",
              ) as Binding | null;
              if (value?.owner === previous && value.writer === writer.current)
                localStorage.removeItem(key);
            }
        } catch {
          /* Storage may be unavailable; ownership checks fail closed. */
        }
      }
    };
  }, [userId]);
  useEffect(() => {
    mounted.current = true;
    pruneProofs(proofRef.current ?? undefined);
    const changed = (event: StorageEvent) => {
      const { mode, game } = current.current;
      if (
        event.key === `${SOCIAL_PREFIX}${bindingKey(mode, game)}` ||
        event.key === `${STORAGE_PREFIX}game:${localSlot(mode, game.seed)}` ||
        event.key === null
      ) {
        localStale.current = true;
        pause(
          "This game's saved copy changed in another tab. Play here without overwriting it, or explicitly choose a cloud/local copy to take over.",
        );
      }
      if (event.key === `${SOCIAL_PREFIX}cloud-event`) {
        const value = readSocial<{ owner: string; writer: string }>(
          "cloud-event",
        );
        if (
          value?.owner === identity.current &&
          value.writer !== writer.current &&
          link.current
        ) {
          pause(
            "Another tab updated this account's cloud save. Refresh and choose a copy before syncing again.",
          );
        }
      }
    };
    window.addEventListener("storage", changed);
    return () => {
      mounted.current = false;
      generation.current++;
      window.removeEventListener("storage", changed);
    };
  }, [pause]);
  useEffect(() => {
    if (
      !link.current ||
      !userId ||
      (lastSynced.current === game && !pending.current) ||
      ["error", "conflict", "loading"].includes(syncState)
    )
      return;
    if (!account.online) {
      setSyncState("queued");
      return;
    }
    if (!account.ready) {
      if (!account.refreshing)
        setSyncError(
          "Sign-in couldn't be refreshed. Your local game is safe; refresh Account, then retry the pending save.",
        );
      return;
    }
    const timeout = setTimeout(() => void send(), 900);
    return () => clearTimeout(timeout);
  }, [
    mode,
    game,
    userId,
    account.online,
    account.ready,
    account.refreshing,
    send,
    tick,
    syncState,
  ]);
  const stopSync = useCallback(() => {
    const owner = identity.current;
    pause();
    if (owner) writeSocial(`consent:${owner}`, false);
    const { mode, game } = current.current;
    const binding = readSocial<Binding>(bindingKey(mode, game));
    if (binding?.writer === writer.current)
      writeSocial(bindingKey(mode, game), null);
  }, [pause]);
  return {
    proof,
    rankNotice,
    submitted,
    continueUnranked,
    recordMove,
    transition,
    startRanked,
    submitScore,
    cloud,
    syncState,
    syncError,
    archive,
    loadCloud,
    uploadLocal,
    resumeCloud,
    stopSync,
    retrySync: () => void send(),
    canPersistLocal: () => !localStale.current,
    captureLocal,
    canSubmit:
      !!userId &&
      proof?.owner === userId &&
      proof.mode === mode &&
      proof.seed === game.seed &&
      game.over &&
      submitted !== proof.proof.runId,
    ranked:
      !!userId &&
      proof?.owner === userId &&
      proof.mode === mode &&
      proof.seed === game.seed,
  };
}
export type GameSocialController = ReturnType<typeof useGameSocial>;
