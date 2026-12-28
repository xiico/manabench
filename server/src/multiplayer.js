const { randomBytes, randomInt, randomUUID } = require("node:crypto");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const Deck = require("./models/Deck");
const DeckGameResult = require("./models/DeckGameResult");
const MultiplayerGame = require("./models/MultiplayerGame");
const User = require("./models/User");
const { hydrateDeckCards } = require("./deckCards");
const { jwtSecret } = require("./middleware/requireAuth");
const { logError } = require("./logger");

const rooms = new Map();
const userRooms = new Map();
const pendingRoomUsers = new Set();
const roomLifetimeMs = 2 * 60 * 60 * 1000;
const maxGameHistoryEntries = 5;
const phasePriorityWindowMs = 5000;
const stackPriorityWindowMs = 30000;
const heldPriorityWindowMs = 3 * 60 * 1000;
const playableZones = new Set(["hand", "stack", "battlefield", "combat", "graveyard", "exile", "command", "library"]);
const cardAttributeZones = new Set(["battlefield", "combat"]);
const faceChangeZones = new Set(["hand", ...cardAttributeZones]);
const faceDownZones = new Set(["hand", "battlefield", "combat", "exile"]);
const concealedZones = new Set(["hand", "exile"]);
const cardCounterTypes = new Set(["Power", "Toughness", "Defense", "+1/+1", "-1/-1", "Loyalty", "Lore", "Stun", "Charge"]);
const counterKinds = new Set(["standard", "keyword", "custom"]);
const flowSteps = [
  { phase: "Beginning", step: "Untap step", hasPriority: false },
  { phase: "Beginning", step: "Upkeep", hasPriority: true },
  { phase: "Beginning", step: "Draw step", hasPriority: true },
  { phase: "Precombat main", step: "Main phase", hasPriority: true },
  { phase: "Combat", step: "Beginning of combat", hasPriority: true },
  { phase: "Combat", step: "Declare attackers", hasPriority: true },
  { phase: "Combat", step: "Declare blockers", hasPriority: true },
  { phase: "Combat", step: "Combat damage", hasPriority: true },
  { phase: "Combat", step: "End of combat", hasPriority: true },
  { phase: "Postcombat main", step: "Main phase", hasPriority: true },
  { phase: "Ending", step: "End step", hasPriority: true },
  { phase: "Ending", step: "Cleanup", hasPriority: false }
];

class MultiplayerError extends Error {}
class GamePersistenceError extends Error {
  constructor(cause) {
    super("Could not save the latest game state.", { cause });
  }
}

function isValidCounterName(name, kind) {
  if (!counterKinds.has(kind)) return false;
  if (kind === "standard") return cardCounterTypes.has(name);
  return typeof name === "string" && name.length > 0 && name.length <= 64 &&
    name.trim() === name && !/[\u0000-\u001f\u007f]/.test(name);
}

function isInstantOrSorcery(card) {
  return /\b(?:instant|sorcery)\b/i.test(card.typeLine || "");
}

function isLandCard(card) {
  return /\bLand\b/i.test(card.typeLine || "");
}

function isCreatureCard(card) {
  return /\bCreature\b/i.test(card.typeLine || "");
}

function isSummoningSicknessCounter(counter) {
  const kind = counter.kind || "standard";
  const name = counter.name.toLowerCase();
  return (kind === "custom" && ["sick", "summoning sickness"].includes(name)) ||
    (kind === "keyword" && name === "sick");
}

function addSummoningSicknessCounter(card) {
  if (!card.counters.some(isSummoningSicknessCounter)) {
    card.counters.push({ name: "Sick", kind: "keyword" });
  }
}

function removeSummoningSicknessCounter(card) {
  card.counters = card.counters.filter((counter) => !isSummoningSicknessCounter(counter));
}

function isEnchantment(card) {
  return /\bEnchantment\b/i.test(card.typeLine || "");
}

function isBattleCard(card) {
  return /\bBattle\b/i.test(card.typeLine || "");
}

function initializeBattleDefense(card) {
  if (!isBattleCard(card) || card.counters.some((counter) => counter.name.toLowerCase() === "defense" &&
    (counter.kind || "standard") === "standard")) return;
  const defense = String(card.defense ?? "");
  if (/^\d+$/.test(defense)) {
    card.counters.push({ name: "Defense", kind: "standard", count: Number(defense) });
  }
}

function resolvedSpellZone(card) {
  return /\b(?:Artifact|Creature|Enchantment|Planeswalker|Battle)\b/i.test(card.typeLine || "")
    ? "battlefield"
    : "graveyard";
}

function cloneGameState(game) {
  return {
    ...game,
    players: game.players.map((player) => ({ ...player, library: [...player.library] })),
    cards: game.cards.map((card) => ({
      ...card,
      counters: (card.counters || []).map((counter) => ({ ...counter })),
      damageAssignment: card.damageAssignment ? {
        ...card.damageAssignment,
        blockers: card.damageAssignment.blockers.map((assignment) => ({ ...assignment }))
      } : null
    })),
    flow: { ...game.flow }
  };
}

function makeGameHistoryEntry(game) {
  const snapshot = cloneGameState(game);
  const priorityRemainingMs = snapshot.flow.priorityDeadlineAt === null
    ? null
    : Math.max(0, snapshot.flow.priorityDeadlineAt - Date.now());
  snapshot.flow.priorityDeadlineAt = null;
  return { game: snapshot, priorityRemainingMs };
}

function recordGameHistory(room, game = room.game) {
  room.gameHistory ||= [];
  room.gameHistory.push(makeGameHistoryEntry(game));
  if (room.gameHistory.length > maxGameHistoryEntries) room.gameHistory.shift();
}

function restoreGameHistoryEntry(entry) {
  const game = cloneGameState(entry.game);
  if (entry.priorityRemainingMs !== null) {
    game.flow.priorityDeadlineAt = Date.now() + entry.priorityRemainingMs;
  }
  return game;
}

function persistedRoomData(room) {
  return {
    code: room.code,
    gameId: room.gameId,
    format: room.game.format,
    status: room.status,
    players: Object.fromEntries(Object.values(room.players).map((player) => [player.userId, {
      userId: player.userId,
      username: player.username,
      deck: player.deck
    }])),
    gameState: makeGameHistoryEntry(room.game),
    gameHistory: room.gameHistory,
    pendingUndo: room.pendingUndo,
    revision: room.revision,
    lastActivity: new Date(room.lastActivity)
  };
}

function makeGameResult(room) {
  const eliminated = room.game.players.filter((player) => player.life < 1);
  if (!eliminated.length) return null;
  const resultPlayer = (player) => ({
    id: player.userId,
    username: room.players[player.userId]?.username || player.username,
    deckName: room.players[player.userId]?.deck?.name || player.deckName
  });
  if (eliminated.length > 1) return { outcome: "draw", winner: null, loser: null };
  const loser = eliminated[0];
  const winner = room.game.players.find((player) => player.userId !== loser.userId);
  return {
    outcome: "win",
    winner: resultPlayer(winner),
    loser: resultPlayer(loser)
  };
}

async function persistGameResult(room) {
  const gameId = room.gameId || room.code;
  const writes = room.game.players.flatMap((player) => {
    const roomPlayer = room.players[player.userId];
    const deckId = roomPlayer?.deck?._id?.toString();
    if (!deckId) return [];
    const outcome = room.result.outcome === "draw"
      ? "draw"
      : room.result.winner.id === player.userId ? "win" : "loss";
    return [{
      updateOne: {
        filter: { gameId, deckId },
        update: { $setOnInsert: { gameId, roomCode: room.code, deckId, ownerId: player.userId, outcome } },
        upsert: true
      }
    }];
  });
  if (writes.length) await DeckGameResult.bulkWrite(writes, { ordered: false });
  await MultiplayerGame.deleteOne({ code: room.code });
}

function restorePersistedRoom(record, now = Date.now()) {
  const players = {};
  for (const [userId, player] of Object.entries(record.players || {})) {
    players[userId] = { ...player, socketId: null };
  }
  return {
    code: record.code,
    gameId: record.gameId || randomUUID(),
    format: record.format,
    players,
    status: record.status,
    result: null,
    game: restoreGameHistoryEntry(record.gameState),
    gameHistory: record.gameHistory || [],
    pendingUndo: record.pendingUndo || null,
    priorityTimer: null,
    priorityTimerDeadline: null,
    revision: record.revision,
    lastActivity: new Date(record.lastActivity).getTime() || now,
    mutationQueue: Promise.resolve()
  };
}

async function persistGameRoom(room) {
  if (!room.game?.flow.started) return;
  await MultiplayerGame.updateOne(
    { code: room.code },
    { $set: persistedRoomData(room) },
    { upsert: true }
  );
}

function captureRoomState(room) {
  return {
    game: room.game ? cloneGameState(room.game) : null,
    status: room.status,
    result: room.result || null,
    gameHistory: [...room.gameHistory],
    pendingUndo: room.pendingUndo ? { ...room.pendingUndo } : null,
    revision: room.revision,
    lastActivity: room.lastActivity
  };
}

function restoreRoomState(room, state) {
  room.game = state.game;
  room.status = state.status;
  room.result = state.result;
  room.gameHistory = state.gameHistory;
  room.pendingUndo = state.pendingUndo;
  room.revision = state.revision;
  room.lastActivity = state.lastActivity;
}

function queueRoomMutation(room, mutation) {
  const pending = (room.mutationQueue || Promise.resolve()).then(mutation);
  room.mutationQueue = pending.catch(() => undefined);
  return pending;
}

async function persistMutation(room, mutation) {
  const previous = captureRoomState(room);
  try {
    mutation();
  } catch (error) {
    restoreRoomState(room, previous);
    throw error;
  }
  if (room.revision === previous.revision) return;
  try {
    if (room.result) await persistGameResult(room);
    else await persistGameRoom(room);
  } catch (error) {
    restoreRoomState(room, previous);
    throw new GamePersistenceError(error);
  }
}

function replyToMutationError(error, ack, fallback) {
  if (error instanceof GamePersistenceError) {
    logError("multiplayer.game_state_save_failed", error.cause);
    if (typeof ack === "function") {
      ack({ ok: false, error: "The game update was not saved. Please try again." });
    }
    return;
  }
  if (typeof ack === "function") ack({ ok: false, error: error.message || fallback });
}

async function restoreActiveGames(io, now = Date.now()) {
  const expiredBefore = new Date(now - roomLifetimeMs);
  const [activeGames] = await Promise.all([
    MultiplayerGame.find({ lastActivity: { $gte: expiredBefore } }).lean(),
    MultiplayerGame.deleteMany({ lastActivity: { $lt: expiredBefore } })
  ]);
  for (const record of activeGames) {
    const room = restorePersistedRoom(record, now);
    rooms.set(room.code, room);
    for (const userId of Object.keys(room.players)) userRooms.set(userId, room.code);
    syncPriorityTimer(io, room);
  }
}

function priorityWindowDuration(flow) {
  return flow.priorityWindowDurationOverrideMs ||
    (flow.priorityKind === "stack" ? stackPriorityWindowMs : phasePriorityWindowMs);
}

function getRoomError(error, fallback) {
  if (error instanceof MultiplayerError) return error.message;
  logError("multiplayer.action_failed", error, { fallback });
  return fallback;
}

function shuffle(cards) {
  for (let index = cards.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [cards[index], cards[swapIndex]] = [cards[swapIndex], cards[index]];
  }
}

async function loadPlayerDeck(deckId, userId) {
  const deck = await Deck.findOne({ _id: deckId, ownerId: userId }).lean();
  return deck ? hydrateDeckCards(deck) : null;
}

function makeCard(card, ownerId, zone) {
  return {
    ...(typeof card.toObject === "function" ? card.toObject() : card),
    gameId: randomUUID(),
    ownerId,
    controllerId: ownerId,
    zone,
    faceDown: false,
    tapped: false,
    counters: [],
    counterDraft: "+1/+1",
    counterNameDraft: "",
    attackTargetId: null,
    defenderId: null,
    stackTargetId: null,
    blockedAttackerId: null,
    damageAssignment: null,
    markedDamage: 0,
    groupId: null,
    groupOrder: null,
    position: null,
    stackOrder: null,
    faceIndex: card.faceIndex || 0
  };
}

function startGame(room) {
  const hasCommander = Object.values(room.players).some(({ deck }) =>
    deck.cards.some((card) => card.isCommander)
  );
  const format = room.format || (hasCommander ? "commander" : "constructed");
  const startingLife = format === "commander" ? 40 : 20;
  const players = Object.values(room.players).map((player) => ({
    userId: player.userId,
    username: player.username,
    deckName: player.deck.name,
    life: startingLife,
    poison: 0,
    commanderTax: 0,
    cardsDrawnThisTurn: 0,
    library: [],
    openingHandDrawn: false,
    mulliganCount: 0,
    openingHandKept: false
  }));
  const startingPlayerId = players[randomInt(players.length)].userId;
  const cards = [];

  for (const playerState of players) {
    const player = room.players[playerState.userId];
    for (const deckCard of player.deck.cards) {
      for (let copy = 0; copy < deckCard.quantity; copy += 1) {
        const commander = Boolean(deckCard.isCommander && copy === 0);
        const gameCard = makeCard(deckCard, player.userId, commander ? "command" : "library");
        cards.push(gameCard);
        if (!commander) playerState.library.push(gameCard.gameId);
      }
    }
    shuffle(playerState.library);
  }

  room.game = {
    players,
    cards,
    nextStackOrder: 0,
    format,
    flow: {
      started: false,
      activePlayerId: startingPlayerId,
      priorityPlayerId: null,
      priorityDeadlineAt: null,
      priorityKind: "phase",
      priorityWindowDurationOverrideMs: null,
      stackPassCount: 0,
      stackResolutionReadyId: null,
      turnNumber: 1,
      stepIndex: 0
    }
  };
  room.gameHistory = [];
  room.pendingUndo = null;
  room.status = "ready";
}

function playerState(room, userId) {
  return room.game.players.find((player) => player.userId === userId);
}

function assertGameActionControl(room, userId) {
  const game = room.game;
  const player = playerState(room, userId);
  if (!player) throw new Error("You are not in that game.");
  if (!player.openingHandKept) {
    throw new Error("Keep your opening hand before taking game actions.");
  }
  const controllerId = game.flow.priorityPlayerId || game.flow.activePlayerId;
  if (game.flow.started && controllerId !== userId) {
    throw new Error("You do not control the game right now.");
  }
  return player;
}

function refreshPriorityWindow(room, userId) {
  const flow = room.game?.flow;
  if (!flow?.priorityDeadlineAt || flow.priorityWindowDurationOverrideMs ||
    flow.priorityPlayerId !== userId ||
    (flow.priorityKind !== "stack" && flow.activePlayerId === userId && !flow.stackResolutionReadyId)) {
    return false;
  }
  flow.priorityDeadlineAt = Date.now() + priorityWindowDuration(flow);
  return true;
}

function topStackCard(game) {
  return game.cards
    .filter((card) => card.zone === "stack")
    .reduce((top, card) => !top || (card.stackOrder || 0) > (top.stackOrder || 0) ? card : top, null);
}

function beginStackPriority(game, playerId) {
  game.flow.priorityPlayerId = playerId;
  game.flow.priorityKind = "stack";
  game.flow.priorityWindowDurationOverrideMs = null;
  game.flow.priorityDeadlineAt = Date.now() + stackPriorityWindowMs;
  game.flow.stackPassCount = 0;
  game.flow.stackResolutionReadyId = null;
}

function extendStackPriorityWindow(game, userId) {
  const flow = game.flow;
  if (flow.priorityKind !== "stack" || flow.priorityPlayerId !== userId ||
    !flow.priorityDeadlineAt || flow.priorityWindowDurationOverrideMs) {
    return;
  }
  flow.priorityWindowDurationOverrideMs = heldPriorityWindowMs;
  flow.priorityDeadlineAt = Date.now() + heldPriorityWindowMs;
}

function passStackPriority(game, userId, now = Date.now()) {
  const nextPlayer = game.players.find((player) => player.userId !== userId);
  if (!nextPlayer) throw new Error("There is no opponent in this game.");
  if (game.flow.stackPassCount === 0) {
    game.flow.stackPassCount = 1;
    game.flow.priorityPlayerId = nextPlayer.userId;
    game.flow.priorityKind = "stack";
    game.flow.priorityWindowDurationOverrideMs = null;
    game.flow.priorityDeadlineAt = now + stackPriorityWindowMs;
    return;
  }

  const top = topStackCard(game);
  if (top) {
    if (top.isAbility) {
      removeGameCard(game, top);
    } else {
      const destination = resolvedSpellZone(top);
      if (destination === "battlefield" && isBattleCard(top) && !top.defenderId) {
        throw new Error("Choose a defender for this Battle before it resolves.");
      }
      clearCombatLinksForCard(game, top);
      if (destination !== "battlefield") top.stackTargetId = null;
      moveGameCardToZone(top, destination);
      top.stackOrder = null;
      if (destination === "battlefield") top.controllerId = top.ownerId;
    }
  }
  game.flow.stackPassCount = 0;
  game.flow.priorityPlayerId = game.flow.activePlayerId;
  game.flow.priorityKind = topStackCard(game) ? "stack" : "phase";
  game.flow.priorityWindowDurationOverrideMs = null;
  game.flow.priorityDeadlineAt = topStackCard(game) ? now + stackPriorityWindowMs : null;
  game.flow.stackResolutionReadyId = null;
}

function setFlowStep(game, stepIndex) {
  game.flow.stepIndex = stepIndex;
  game.flow.priorityPlayerId = flowSteps[stepIndex].hasPriority
    ? game.flow.activePlayerId
    : null;
  game.flow.priorityKind = "phase";
  game.flow.priorityDeadlineAt = null;
  game.flow.priorityWindowDurationOverrideMs = null;
  game.flow.stackPassCount = 0;
}

function advanceFlowStep(game) {
  if (game.flow.stepIndex >= flowSteps.length - 1) {
    throw new Error("The turn is at cleanup. End the turn to continue.");
  }
  setFlowStep(game, game.flow.stepIndex + 1);
}

function expirePriorityWindow(room, now = Date.now()) {
  const flow = room.game?.flow;
  const hasStackPriority = flow?.priorityKind === "stack" && topStackCard(room.game);
  if (room.pendingUndo || !flow?.priorityDeadlineAt || flow.priorityDeadlineAt > now ||
    (!hasStackPriority && !flowSteps[flow.stepIndex].hasPriority) ||
    (!hasStackPriority && flow.priorityPlayerId === flow.activePlayerId && !flow.stackResolutionReadyId) ||
    room.status !== "ready") {
    return false;
  }
  if (hasStackPriority) {
    passStackPriority(room.game, flow.priorityPlayerId, now);
  } else {
    advanceFlowStep(room.game);
  }
  room.revision += 1;
  room.lastActivity = now;
  return true;
}

function publicGameSnapshot(room, game, viewerId) {
  const players = Object.values(room.players).map((player) => {
    const state = game?.players.find((item) => item.userId === player.userId);
    return {
      id: player.userId,
      username: player.username,
      isSelf: player.userId === viewerId,
      connected: Boolean(player.socketId),
      deckName: player.deck?.name || "",
      life: state?.life ?? 20,
      poison: state?.poison ?? 0,
      commanderTax: state?.commanderTax ?? 0,
      cardsDrawnThisTurn: state?.cardsDrawnThisTurn ?? 0,
      libraryCount: state?.library.length ?? 0,
      handCount: game?.cards.filter((card) => card.ownerId === player.userId && card.zone === "hand").length ?? 0,
      openingHandDrawn: player.userId === viewerId && Boolean(state?.openingHandDrawn),
      mulliganCount: player.userId === viewerId ? state?.mulliganCount ?? 0 : null,
      openingHandKept: player.userId === viewerId && Boolean(state?.openingHandKept)
    };
  });

  const cards = (game?.cards || [])
    .filter((card) => card.zone !== "library")
    .filter((card) => card.zone !== "hand" || card.ownerId === viewerId)
    .map((card) => {
      const isMine = card.ownerId === viewerId;
      const hidden = card.faceDown && !isMine;
      return {
        gameId: card.gameId,
        ownerId: card.ownerId,
        isMine,
        zone: card.zone === "stack" ? "stack" : (["battlefield", "combat"].includes(card.zone)
          ? card.controllerId || card.ownerId
          : card.ownerId) === viewerId ? card.zone : `opponent-${card.zone}`,
        scryfallId: hidden ? "" : card.scryfallId,
        name: hidden ? "Face-down card" : card.name,
        imageUrl: hidden ? "" : card.imageUrl,
        typeLine: hidden ? "" : card.typeLine,
        oracleText: hidden ? "" : card.oracleText,
        faces: hidden ? [] : card.faces,
        manaCost: hidden ? "" : card.manaCost || "",
        manaValue: hidden ? null : card.manaValue ?? null,
        colors: hidden ? [] : card.colors || [],
        colorIdentity: hidden ? [] : card.colorIdentity || [],
        keywords: hidden ? [] : card.keywords || [],
        rarity: hidden ? "" : card.rarity || "",
        set: hidden ? "" : card.set || "",
        setName: hidden ? "" : card.setName || "",
        producedMana: hidden ? [] : card.producedMana || [],
        loyalty: hidden ? null : card.loyalty ?? null,
        defense: hidden ? null : card.defense ?? null,
        isToken: Boolean(card.isToken),
        isAbility: Boolean(card.isAbility),
        abilitySourceId: card.abilitySourceId || null,
        faceIndex: hidden ? 0 : card.faceIndex,
        faceDown: card.faceDown,
        tapped: card.tapped,
        counters: hidden ? [] : card.counters,
        counterDraft: isMine ? card.counterDraft : "",
        counterNameDraft: isMine ? card.counterNameDraft : "",
        power: hidden ? null : card.power ?? null,
        toughness: hidden ? null : card.toughness ?? null,
        attackTargetId: hidden ? null : card.attackTargetId || null,
        stackTargetId: hidden ? null : card.stackTargetId || null,
        defenderId: hidden ? null : card.defenderId || null,
        blockedAttackerId: hidden ? null : card.blockedAttackerId || null,
        damageAssignment: hidden ? null : card.damageAssignment || null,
        markedDamage: hidden ? 0 : card.markedDamage || 0,
        groupId: card.groupId,
        groupOrder: card.groupOrder,
        position: card.position || null,
        stackOrder: card.stackOrder ?? null
      };
    });

  return {
    players,
    game: game ? {
      format: game.format,
      cards,
      flow: {
        started: game.flow.started,
        activePlayerId: game.flow.activePlayerId,
        priorityPlayerId: game.flow.priorityPlayerId,
        priorityDeadlineAt: game.flow.priorityDeadlineAt,
        priorityKind: game.flow.priorityKind || "phase",
        priorityDurationMs: priorityWindowDuration(game.flow),
        priorityHeld: Boolean(game.flow.priorityWindowDurationOverrideMs),
        stackResolutionReadyId: game.flow.stackResolutionReadyId || null,
        turnNumber: game.flow.turnNumber,
        phase: flowSteps[game.flow.stepIndex].phase,
        step: flowSteps[game.flow.stepIndex].step,
        hasPriority: flowSteps[game.flow.stepIndex].hasPriority || game.flow.priorityKind === "stack",
        canAdvance: !flowSteps[game.flow.stepIndex].hasPriority && game.flow.priorityKind !== "stack" &&
          !game.cards.some((card) => card.zone === "stack") &&
          game.flow.stepIndex < flowSteps.length - 1,
        canEndTurn: game.flow.stepIndex === flowSteps.length - 1 &&
          !game.cards.some((card) => card.zone === "stack")
      }
    } : null
  };
}

function publicState(room, viewerId) {
  const snapshot = publicGameSnapshot(room, room.game, viewerId);
  return {
    code: room.code,
    status: room.status,
    revision: room.revision,
    result: room.result || null,
    format: room.format || room.game.format,
    players: snapshot.players,
    game: snapshot.game ? {
      ...snapshot.game,
      undo: {
        available: room.gameHistory?.length || 0,
        pending: room.pendingUndo ? {
          requestedBy: room.pendingUndo.requestedBy,
          requesterName: room.players[room.pendingUndo.requestedBy]?.username || "Opponent",
          actionCount: room.pendingUndo.actionCount,
          preview: publicGameSnapshot(
            room,
            room.gameHistory[room.pendingUndo.targetIndex].game,
            viewerId
          )
        } : null
      }
    } : null
  };
}

function getUndoPreview(room, userId, actionCount) {
  if (!room.game || room.status !== "ready") throw new Error("The game is not ready.");
  if (room.pendingUndo) throw new Error("A rewind request is already pending.");
  if (room.game.flow.activePlayerId !== userId) throw new Error("Only the active player can preview a rewind.");
  const available = room.gameHistory?.length || 0;
  if (!Number.isInteger(actionCount) || actionCount < 1 || actionCount > available) {
    throw new Error("Choose a valid number of actions to rewind.");
  }
  return {
    revision: room.revision,
    ...publicGameSnapshot(room, room.gameHistory[room.gameHistory.length - actionCount].game, userId)
  };
}

function findCard(game, gameId) {
  return game.cards.find((card) => card.gameId === gameId);
}

function currentPower(card) {
  const standardCounters = (card.counters || []).filter((counter) =>
    (counter.kind || "standard") === "standard"
  );
  const powerCounter = standardCounters.find((counter) => counter.name === "Power");
  const toughnessCounter = standardCounters.find((counter) => counter.name === "Toughness");
  const printedPower = powerCounter ? powerCounter.count : toughnessCounter ? 0 : card.power;
  if (printedPower === null || printedPower === undefined || !/^-?\d+$/.test(String(printedPower))) {
    return null;
  }
  const powerModifier = (card.counters || []).reduce((total, counter) => {
    if (counter.kind === "keyword" || counter.name === "Power" || counter.name === "Toughness") return total;
    const match = /^([+-]?\d+)\/([+-]?\d+)$/.exec(counter.name || "");
    return match ? total + Number(match[1]) * counter.count : total;
  }, 0);
  return Number(printedPower) + powerModifier;
}

function applyLoyaltyDamage(card, amount) {
  if (!amount) return;
  const counter = card.counters.find((item) => item.name.toLowerCase() === "loyalty");
  const startingLoyalty = Number.parseInt(card.loyalty, 10);
  const loyalty = counter?.count ?? (Number.isInteger(startingLoyalty) ? startingLoyalty : 0);
  const nextLoyalty = Math.max(0, loyalty - amount);
  if (counter) counter.count = nextLoyalty;
  else card.counters.push({ name: "Loyalty", kind: "standard", count: nextLoyalty });
}

function applyBattleDamage(card, amount) {
  if (!amount) return;
  let counter = card.counters.find((item) => item.name.toLowerCase() === "defense" && (item.kind || "standard") === "standard");
  const printedDefense = String(card.defense ?? "");
  const defense = counter?.count ?? (/^\d+$/.test(printedDefense) ? Number(printedDefense) : 0);
  const nextDefense = Math.max(0, defense - amount);
  if (counter) counter.count = nextDefense;
  else card.counters.push({ name: "Defense", kind: "standard", count: nextDefense });
}

function clearCombatLinksForCard(game, card) {
  if (card.blockedAttackerId) {
    const attacker = findCard(game, card.blockedAttackerId);
    if (attacker) attacker.damageAssignment = null;
  }
  for (const other of game.cards) {
    if (other.gameId === card.gameId) continue;
    if (other.blockedAttackerId === card.gameId) {
      other.blockedAttackerId = null;
      other.markedDamage = 0;
    }
    if (other.attackTargetId === card.gameId) {
      other.attackTargetId = null;
      other.damageAssignment = null;
    }
  }
  card.attackTargetId = null;
  card.blockedAttackerId = null;
  card.damageAssignment = null;
  card.markedDamage = 0;
}

function resetCombatDamage(game) {
  for (const card of game.cards) {
    card.attackTargetId = null;
    card.blockedAttackerId = null;
    card.damageAssignment = null;
    card.markedDamage = 0;
  }
}

function peekLibrary(room, userId, action, count) {
  if (!room.game || room.status !== "ready") throw new Error("The game is not ready.");
  if (room.pendingUndo) throw new Error("A rewind request is pending.");
  if (!["scry", "surveil"].includes(action)) throw new Error("Invalid library action.");
  const player = assertGameActionControl(room, userId);
  if (!Number.isInteger(count) || count < 1 || count > player.library.length) {
    throw new Error("Choose a valid number of cards to look at.");
  }
  const cards = player.library.slice(-count).reverse().map((gameId) => {
    const card = findCard(room.game, gameId);
    if (!card) throw new Error("The library state is invalid.");
    return {
      gameId: card.gameId,
      name: card.name,
      imageUrl: card.imageUrl,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      faces: card.faces,
      faceIndex: card.faceIndex
    };
  });
  if (refreshPriorityWindow(room, userId)) {
    room.revision += 1;
    room.lastActivity = Date.now();
  }
  return cards;
}

function searchLibrary(room, userId) {
  if (!room.game || room.status !== "ready") throw new Error("The game is not ready.");
  if (room.pendingUndo) throw new Error("A rewind request is pending.");
  const player = assertGameActionControl(room, userId);
  const cards = player.library.map((gameId) => {
    const card = findCard(room.game, gameId);
    if (!card) throw new Error("The library state is invalid.");
    return {
      gameId: card.gameId,
      name: card.name,
      imageUrl: card.imageUrl,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      faces: card.faces,
      faceIndex: card.faceIndex
    };
  });
  if (refreshPriorityWindow(room, userId)) {
    room.revision += 1;
    room.lastActivity = Date.now();
  }
  return cards;
}

function groupMembers(game, card) {
  return card.groupId
    ? game.cards.filter((item) => item.groupId === card.groupId)
    : [card];
}

function removeGameCard(game, card) {
  const groupId = card.groupId;
  const index = game.cards.indexOf(card);
  if (index >= 0) game.cards.splice(index, 1);
  if (!groupId) return;

  const remaining = game.cards.filter((item) => item.groupId === groupId)
    .sort((first, second) => first.groupOrder - second.groupOrder);
  if (remaining.length < 2) {
    for (const member of remaining) {
      member.groupId = null;
      member.groupOrder = null;
    }
    return;
  }
  remaining.forEach((member, order) => { member.groupOrder = order; });
}

function resetCardForZoneChange(card) {
  card.tapped = false;
  card.counters = [];
  card.faceDown = false;
  card.faceIndex = 0;
  card.defenderId = null;
}

function moveGameCardToZone(card, zone) {
  const inPlayZone = (value) => ["battlefield", "combat"].includes(value);
  const enteringPlayZone = !inPlayZone(card.zone) && inPlayZone(zone);
  const preserveFaceDown = card.faceDown && concealedZones.has(card.zone) && concealedZones.has(zone);
  const preserveBattleDefender = isBattleCard(card) &&
    ((card.zone === "hand" && zone === "stack") || (card.zone === "stack" && zone === "battlefield"))
    ? card.defenderId
    : null;
  if (card.zone !== zone && !(inPlayZone(card.zone) && inPlayZone(zone))) {
    resetCardForZoneChange(card);
    card.defenderId = preserveBattleDefender || null;
    if (preserveFaceDown) card.faceDown = true;
    card.position = null;
  }
  card.zone = zone;
  if (enteringPlayZone && isCreatureCard(card)) addSummoningSicknessCounter(card);
  if (inPlayZone(zone)) initializeBattleDefense(card);
}

function requestUndo(room, userId, actionCount) {
  if (!room.game || room.status !== "ready") throw new Error("The game is not ready.");
  if (room.pendingUndo) throw new Error("A rewind request is already pending.");
  if (room.game.flow.activePlayerId !== userId) throw new Error("Only the active player can request a rewind.");
  const available = room.gameHistory?.length || 0;
  if (!Number.isInteger(actionCount) || actionCount < 1 || actionCount > available) {
    throw new Error("Choose a valid number of actions to rewind.");
  }
  const opponentId = Object.keys(room.players).find((id) => id !== userId);
  if (!opponentId) throw new Error("There is no opponent in this game.");
  const deadline = room.game.flow.priorityDeadlineAt;
  room.pendingUndo = {
    requestedBy: userId,
    opponentId,
    actionCount,
    targetIndex: room.gameHistory.length - actionCount,
    priorityRemainingMs: deadline ? Math.max(0, deadline - Date.now()) : null
  };
  room.game.flow.priorityDeadlineAt = null;
  room.revision += 1;
  room.lastActivity = Date.now();
}

function respondToUndo(room, userId, accept) {
  const pending = room.pendingUndo;
  if (!pending) throw new Error("There is no rewind request to respond to.");
  if (pending.opponentId !== userId) throw new Error("Only the opponent can respond to this rewind request.");
  if (typeof accept !== "boolean") throw new Error("Choose whether to accept the rewind request.");

  if (accept) {
    room.game = restoreGameHistoryEntry(room.gameHistory[pending.targetIndex]);
    room.gameHistory = room.gameHistory.slice(0, pending.targetIndex);
  } else if (pending.priorityRemainingMs !== null) {
    room.game.flow.priorityDeadlineAt = Date.now() + pending.priorityRemainingMs;
  }
  room.pendingUndo = null;
  room.revision += 1;
  room.lastActivity = Date.now();
}

function isScryfallImageUrl(value) {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "cards.scryfall.io";
  } catch {
    return false;
  }
}

function normalizeTokenData(token) {
  if (!token || typeof token !== "object" || Array.isArray(token) ||
    typeof token.scryfallId !== "string" || token.scryfallId.length > 100 ||
    typeof token.name !== "string" || !token.name.trim() || token.name.trim().length > 100 ||
    typeof token.imageUrl !== "string" || token.imageUrl.length > 2048 || !isScryfallImageUrl(token.imageUrl) ||
    typeof token.typeLine !== "string" || token.typeLine.length > 200 ||
    typeof token.oracleText !== "string" || token.oracleText.length > 4000 ||
    (token.manaCost !== undefined && (typeof token.manaCost !== "string" || token.manaCost.length > 120)) ||
    (token.manaValue !== null && token.manaValue !== undefined && (typeof token.manaValue !== "number" || !Number.isFinite(token.manaValue) || token.manaValue < 0 || token.manaValue > 100)) ||
    ["keywords", "colors", "colorIdentity", "producedMana"].some(key => token[key] !== undefined &&
      (!Array.isArray(token[key]) || token[key].length > 10 || token[key].some(value => typeof value !== "string" || value.length > 32))) ||
    ["rarity", "set", "setName"].some(key => token[key] !== undefined &&
      (typeof token[key] !== "string" || token[key].length > (key === "setName" ? 120 : 32))) ||
    (token.loyalty !== null && token.loyalty !== undefined && (typeof token.loyalty !== "string" || token.loyalty.length > 20)) ||
    (token.defense !== null && token.defense !== undefined && (typeof token.defense !== "string" || token.defense.length > 20)) ||
    (token.power !== null && token.power !== undefined && (typeof token.power !== "string" || token.power.length > 20)) ||
    (token.toughness !== null && token.toughness !== undefined && (typeof token.toughness !== "string" || token.toughness.length > 20)) ||
    !Array.isArray(token.faces) || token.faces.length > 2) {
    throw new Error("Invalid token data.");
  }

  const faces = token.faces.map((face) => {
    if (!face || typeof face !== "object" || typeof face.name !== "string" ||
      face.name.length > 100 || typeof face.typeLine !== "string" || face.typeLine.length > 200 ||
      typeof face.oracleText !== "string" || face.oracleText.length > 4000 ||
      (face.manaCost !== undefined && (typeof face.manaCost !== "string" || face.manaCost.length > 120)) ||
      (face.loyalty !== null && face.loyalty !== undefined && (typeof face.loyalty !== "string" || face.loyalty.length > 20)) ||
      (face.defense !== null && face.defense !== undefined && (typeof face.defense !== "string" || face.defense.length > 20)) ||
      (face.colors !== undefined && (!Array.isArray(face.colors) || face.colors.length > 6 || face.colors.some(color => typeof color !== "string" || color.length > 8))) ||
      (face.power !== null && face.power !== undefined && (typeof face.power !== "string" || face.power.length > 20)) ||
      (face.toughness !== null && face.toughness !== undefined && (typeof face.toughness !== "string" || face.toughness.length > 20)) ||
      typeof face.imageUrl !== "string" || face.imageUrl.length > 2048 || !isScryfallImageUrl(face.imageUrl)) {
      throw new Error("Invalid token data.");
    }
    return {
      name: face.name,
      manaCost: face.manaCost || "",
      typeLine: face.typeLine,
      oracleText: face.oracleText,
      imageUrl: face.imageUrl,
      power: face.power ?? null,
      toughness: face.toughness ?? null,
      loyalty: face.loyalty ?? null,
      defense: face.defense ?? null,
      colors: face.colors || []
    };
  });

  return {
    scryfallId: token.scryfallId,
    name: token.name.trim(),
    manaCost: token.manaCost || "",
    manaValue: token.manaValue ?? null,
    colors: token.colors || [],
    colorIdentity: token.colorIdentity || [],
    keywords: token.keywords || [],
    rarity: token.rarity || "",
    set: token.set || "",
    setName: token.setName || "",
    producedMana: token.producedMana || [],
    imageUrl: token.imageUrl,
    typeLine: token.typeLine,
    oracleText: token.oracleText,
    power: token.power ?? null,
    toughness: token.toughness ?? null,
    loyalty: token.loyalty ?? null,
    defense: token.defense ?? null,
    faces
  };
}

function applyAction(room, userId, action) {
  if (!room.game || room.status !== "ready") throw new Error("The game is not ready.");
  if (room.pendingUndo) throw new Error("A rewind request is pending.");
  if (!action || typeof action.type !== "string") throw new Error("Invalid game action.");
  const game = room.game;
  const initialStackOrder = game.nextStackOrder;
  const gameWasStarted = game.flow.started;
  const previousGame = gameWasStarted &&
    !["flow-pass-priority", "flow-hold-priority"].includes(action.type)
    ? cloneGameState(game)
    : null;
  const player = playerState(room, userId);
  if (!player) throw new Error("You are not in that game.");
  const handSetupActions = ["opening-hand", "keep-hand"];
  const flowActions = ["flow-advance", "flow-pass-priority", "flow-hold-priority", "flow-end-turn"];
  const movingOwnCardToGraveyard = action.type === "move" && action.zone === "graveyard";
  const movingStackCard = action.type === "move" && game.cards.some((card) =>
    card.gameId === action.gameId && card.zone === "stack"
  );
  if (!handSetupActions.includes(action.type) && !flowActions.includes(action.type) &&
    (!movingOwnCardToGraveyard || movingStackCard)) {
    assertGameActionControl(room, userId);
  }

  switch (action.type) {
    case "opening-hand": {
      if (player.openingHandKept) throw new Error("You have already kept your opening hand.");
      let count = 7;
      if (player.openingHandDrawn) {
        if (player.mulliganCount >= 6) throw new Error("You cannot mulligan below one card.");
        const hand = game.cards.filter((card) => card.ownerId === userId && card.zone === "hand");
        for (const card of hand) {
          moveGameCardToZone(card, "library");
          card.groupId = null;
          card.groupOrder = null;
          if (!player.library.includes(card.gameId)) player.library.push(card.gameId);
        }
        shuffle(player.library);
        player.mulliganCount += 1;
        count = Math.max(1, 7 - player.mulliganCount);
      } else {
        player.openingHandDrawn = true;
      }
      for (let index = 0; index < count && player.library.length; index += 1) {
        const card = findCard(game, player.library.pop());
        moveGameCardToZone(card, "hand");
      }
      break;
    }
    case "keep-hand":
      if (!player.openingHandDrawn || player.openingHandKept) {
        throw new Error("Draw an opening hand before keeping it.");
      }
      player.openingHandKept = true;
      if (game.players.every((playerState) => playerState.openingHandKept)) {
        game.flow.started = true;
        setFlowStep(game, 0);
      }
      break;
    case "flow-advance": {
      if (!game.flow.started) throw new Error("Both players must keep their opening hands first.");
      if (game.flow.activePlayerId !== userId) {
        throw new Error("Only the active player can control the game flow.");
      }
      if (topStackCard(game)) throw new Error("Resolve all spells before advancing this step.");
      if (flowSteps[game.flow.stepIndex].hasPriority || game.flow.priorityKind === "stack") {
        throw new Error("Pass priority before advancing this step.");
      }
      if (game.flow.stepIndex === 0) {
        const tappedPermanents = game.cards.filter((card) =>
          cardAttributeZones.has(card.zone) && card.controllerId === userId && card.tapped
        );
        if (tappedPermanents.length && !Array.isArray(action.untapCardIds)) {
          throw new Error("Choose permanents to untap before advancing.");
        }
        if (action.untapCardIds !== undefined) {
          if (!Array.isArray(action.untapCardIds) ||
            new Set(action.untapCardIds).size !== action.untapCardIds.length) {
            throw new Error("Invalid untap selection.");
          }
          const tappedCardIds = new Set(tappedPermanents.map((card) => card.gameId));
          if (action.untapCardIds.some((gameId) => !tappedCardIds.has(gameId))) {
            throw new Error("Choose only your tapped permanents to untap.");
          }
          for (const card of tappedPermanents) {
            if (action.untapCardIds.includes(card.gameId)) card.tapped = false;
          }
        }
      } else if (action.untapCardIds !== undefined) {
        throw new Error("Untap selection is only valid during the untap step.");
      }
      advanceFlowStep(game);
      break;
    }
    case "flow-pass-priority": {
      if (!game.flow.started) throw new Error("Both players must keep their opening hands first.");
      if ((!flowSteps[game.flow.stepIndex].hasPriority && game.flow.priorityKind !== "stack") ||
        game.flow.priorityPlayerId !== userId) {
        throw new Error("You do not have priority.");
      }
      if (topStackCard(game) && game.flow.priorityKind !== "stack") {
        throw new Error("Resolve all spells before passing phase priority.");
      }
      if (game.flow.priorityKind === "stack" && topStackCard(game)) {
        passStackPriority(game, userId);
      } else if (userId === game.flow.activePlayerId) {
        const opponent = game.players.find((playerState) => playerState.userId !== userId);
        if (!opponent) throw new Error("There is no opponent in this game.");
        game.flow.priorityPlayerId = opponent.userId;
        game.flow.priorityKind = "phase";
        game.flow.priorityWindowDurationOverrideMs = null;
        game.flow.priorityDeadlineAt = Date.now() + phasePriorityWindowMs;
      } else {
        advanceFlowStep(game);
      }
      break;
    }
    case "flow-hold-priority": {
      if (!game.flow.started || game.flow.priorityPlayerId !== userId ||
        (game.flow.priorityKind !== "stack" && userId === game.flow.activePlayerId &&
          !game.flow.stackResolutionReadyId) ||
        !game.flow.priorityDeadlineAt) {
        throw new Error("You do not have a timed priority window to hold.");
      }
      game.flow.priorityWindowDurationOverrideMs = heldPriorityWindowMs;
      game.flow.priorityDeadlineAt = Date.now() + heldPriorityWindowMs;
      break;
    }
    case "flow-end-turn": {
      if (!game.flow.started) throw new Error("Both players must keep their opening hands first.");
      if (game.flow.activePlayerId !== userId) {
        throw new Error("Only the active player can control the game flow.");
      }
      if (topStackCard(game)) throw new Error("Resolve all spells before advancing the turn.");
      const hasPriority = (flowSteps[game.flow.stepIndex].hasPriority || game.flow.priorityKind === "stack") &&
        game.flow.priorityPlayerId === userId;
      const isCleanup = game.flow.stepIndex === flowSteps.length - 1 &&
        game.flow.priorityPlayerId === null;
      if (!hasPriority && !isCleanup) {
        throw new Error("You can only end your turn when you have priority or during cleanup.");
      }
      const activeIndex = game.players.findIndex((playerState) => playerState.userId === userId);
      const nextPlayer = game.players[(activeIndex + 1) % game.players.length];
      game.flow.activePlayerId = nextPlayer.userId;
      game.flow.turnNumber += 1;
      for (const card of game.cards) {
        if (card.controllerId === nextPlayer.userId && isCreatureCard(card)) {
          removeSummoningSicknessCounter(card);
        }
      }
      for (const playerState of game.players) playerState.cardsDrawnThisTurn = 0;
      setFlowStep(game, 0);
      resetCombatDamage(game);
      break;
    }
    case "draw":
    case "mill": {
      const count = action.type === "mill" ? 1 : action.count;
      if (!Number.isInteger(count) || count < 1 || count > 7) throw new Error("Invalid draw count.");
      for (let index = 0; index < count && player.library.length; index += 1) {
        const card = findCard(game, player.library.pop());
        moveGameCardToZone(card, action.type === "mill" ? "graveyard" : "hand");
        if (action.type === "draw") player.cardsDrawnThisTurn = (player.cardsDrawnThisTurn ?? 0) + 1;
      }
      break;
    }
    case "shuffle":
      shuffle(player.library);
      break;
    case "library-look": {
      if (!["scry", "surveil"].includes(action.method)) throw new Error("Invalid library action.");
      if (!Array.isArray(action.cards) || !action.cards.length || action.cards.length > player.library.length) {
        throw new Error("Choose a valid number of cards to look at.");
      }
      const expectedCards = player.library.slice(-action.cards.length).reverse();
      const selectedCards = action.cards.map((selection, index) => {
        const validDestination = selection?.destination === "top" ||
          (action.method === "scry" && selection?.destination === "bottom") ||
          (action.method === "surveil" && selection?.destination === "graveyard");
        if (!validDestination) throw new Error("Invalid library action destination.");
        if (selection.gameId !== expectedCards[index]) {
          throw new Error("Those cards are no longer on top of your library.");
        }
        const card = findCard(game, selection.gameId);
        if (!card || card.ownerId !== userId) {
          throw new Error("Those cards are no longer on top of your library.");
        }
        return { card, destination: selection.destination };
      });
      player.library.splice(-selectedCards.length, selectedCards.length);
      const cardsToTop = [];
      const cardsToBottom = [];
      for (const { card, destination } of selectedCards) {
        if (destination === "top") cardsToTop.push(card.gameId);
        else if (destination === "bottom") cardsToBottom.push(card.gameId);
        else moveGameCardToZone(card, "graveyard");
      }
      player.library.push(...cardsToTop.reverse());
      player.library.unshift(...cardsToBottom.reverse());
      break;
    }
    case "library-search": {
      if (!Array.isArray(action.cards) || !action.cards.length || action.cards.length > player.library.length) {
        throw new Error("Choose at least one card from your library.");
      }
      const selectedCards = action.cards.map((selection) => {
        const card = findCard(game, selection?.gameId);
        const destination = selection?.zone;
        const opponentBattlefield = destination === "opponent-battlefield";
        if (!card || card.ownerId !== userId || card.zone !== "library" ||
          !player.library.includes(card.gameId) ||
          (!playableZones.has(destination) && !opponentBattlefield) || destination === "library") {
          throw new Error("Select cards from your library and choose a valid destination.");
        }
        if ((destination === "battlefield" || destination === "combat" || opponentBattlefield) &&
          isInstantOrSorcery(card)) {
          throw new Error("Instants and sorceries cannot be moved to play areas.");
        }
        if (destination === "stack" && isLandCard(card)) {
          throw new Error("Lands cannot be put on the stack.");
        }
        if (opponentBattlefield && !Object.keys(room.players).some((id) => id !== userId)) {
          throw new Error("There is no opponent in this game.");
        }
        return { card, destination, opponentBattlefield };
      });
      if (new Set(selectedCards.map(({ card }) => card.gameId)).size !== selectedCards.length) {
        throw new Error("Choose each library card only once.");
      }
      for (const { card, destination, opponentBattlefield } of selectedCards) {
        const zone = opponentBattlefield ? "battlefield" : destination;
        moveGameCardToZone(card, zone);
        card.stackOrder = zone === "stack" ? ++game.nextStackOrder : null;
        card.controllerId = ["battlefield", "combat"].includes(zone)
          ? opponentBattlefield ? Object.keys(room.players).find((id) => id !== userId) : userId
          : card.ownerId;
        player.library = player.library.filter((gameId) => gameId !== card.gameId);
      }
      shuffle(player.library);
      if (selectedCards.some(({ destination }) => destination === "stack")) {
        beginStackPriority(game, userId);
      }
      break;
    }
    case "life": {
      if (!Number.isInteger(action.amount) || Math.abs(action.amount) > 1000) throw new Error("Invalid life change.");
      player.life += action.amount;
      break;
    }
    case "poison": {
      const target = action.playerId ? playerState(room, action.playerId) : player;
      if (!target || ![-1, 1].includes(action.amount) || target.poison + action.amount < 0) {
        throw new Error("Invalid poison counter change.");
      }
      target.poison += action.amount;
      break;
    }
    case "commander-tax": {
      if (![-2, 2].includes(action.amount) || player.commanderTax + action.amount < 0) {
        throw new Error("Invalid commander tax change.");
      }
      player.commanderTax += action.amount;
      break;
    }
    case "format":
      throw new Error("The game format cannot be changed after room creation.");
    case "create-token": {
      if (!Number.isInteger(action.count) || action.count < 1 || action.count > 20) {
        throw new Error("Token quantity must be between 1 and 20.");
      }
      const token = normalizeTokenData(action.token);
      for (let index = 0; index < action.count; index += 1) {
        const tokenCard = {
          ...token,
          gameId: randomUUID(),
          ownerId: userId,
          controllerId: userId,
          zone: "battlefield",
          faceDown: false,
          tapped: false,
          counters: [],
          counterDraft: "+1/+1",
          counterNameDraft: "",
          attackTargetId: null,
          defenderId: null,
          blockedAttackerId: null,
          damageAssignment: null,
          markedDamage: 0,
          groupId: null,
          groupOrder: null,
          position: null,
          faceIndex: 0,
          isToken: true
        };
        if (isCreatureCard(tokenCard)) addSummoningSicknessCounter(tokenCard);
        initializeBattleDefense(tokenCard);
        game.cards.push(tokenCard);
      }
      break;
    }
    case "move": {
      const card = findCard(game, action.gameId);
      const opponentBattlefield = action.zone === "opponent-battlefield";
      const hasPosition = action.position !== undefined;
      if (hasPosition && (action.zone !== "battlefield" && !opponentBattlefield ||
        !action.position || !Number.isFinite(action.position.x) || !Number.isFinite(action.position.y) ||
        action.position.x < 0 || action.position.x > 100 || action.position.y < 0 || action.position.y > 100)) {
        throw new Error("Invalid battlefield position.");
      }
      if (!card || (card.ownerId !== userId && card.zone !== "stack") ||
        (!playableZones.has(action.zone) && !opponentBattlefield)) {
        throw new Error("This card cannot be moved there.");
      }
      if (card.isAbility) throw new Error("Stack abilities resolve when both players pass priority.");
      const opponentId = opponentBattlefield
        ? Object.keys(room.players).find((id) => id !== userId)
        : null;
      if (opponentBattlefield && !opponentId) throw new Error("There is no opponent in this game.");

      const members = groupMembers(game, card);
      const isAttachedCard = card.groupId && members.some((member) =>
        (member.groupOrder ?? 0) < (card.groupOrder ?? 0)
      );
      const movingMembers = isAttachedCard ? [card] : members;
      const movingFromStack = movingMembers.some((member) => member.zone === "stack");
      const requestedDestination = opponentBattlefield ? "battlefield" : action.zone;
      const destination = card.zone === "command" && requestedDestination === "battlefield"
        ? "stack"
        : requestedDestination;
      for (const member of movingMembers) {
        if (["battlefield", "combat"].includes(destination) && isInstantOrSorcery(member)) {
          throw new Error("Instants and sorceries cannot be moved to play areas.");
        }
        if (member.zone === "hand" && destination === "battlefield" && !isLandCard(member)) {
          throw new Error("Cast this card to the stack before moving it to the battlefield.");
        }
        if (member.zone === "hand" && destination === "combat") {
          throw new Error("Move cards from hand to the battlefield before combat.");
        }
        if (member.zone === "hand" && destination === "stack" && isLandCard(member)) {
          throw new Error("Lands are played directly to the battlefield.");
        }
        if (member.zone === "hand" && destination === "stack" && isBattleCard(member) && !member.defenderId) {
          throw new Error("Choose a defender for this Battle before casting it.");
        }
        if (member.zone === "stack" && destination === "battlefield" && isBattleCard(member) && !member.defenderId) {
          throw new Error("Choose a defender for this Battle before it resolves.");
        }
        if (destination === "stack" && isLandCard(member)) {
          throw new Error("Lands cannot be put on the stack.");
        }
      }
      if (isAttachedCard) {
        card.groupId = null;
        card.groupOrder = null;
        if (members.length === 2) {
          const remaining = members.find((member) => member !== card);
          remaining.groupId = null;
          remaining.groupOrder = null;
        }
      }
      for (const member of movingMembers) {
        const movedFromStack = member.zone === "stack";
        const previousControllerId = member.controllerId;
        if (member.zone !== destination) clearCombatLinksForCard(game, member);
        if (movedFromStack && destination !== "stack" && destination !== "battlefield") member.stackTargetId = null;
        if (member.isToken && !["battlefield", "combat"].includes(destination)) {
          removeGameCard(game, member);
          continue;
        }
        moveGameCardToZone(member, destination);
        member.stackOrder = destination === "stack" ? ++game.nextStackOrder : null;
        if (hasPosition && destination === "battlefield") member.position = action.position;
        member.controllerId = ["battlefield", "combat"].includes(destination)
          ? opponentId || (movedFromStack ? member.ownerId : userId)
          : member.ownerId;
        if (isCreatureCard(member) && member.controllerId !== previousControllerId &&
          ["battlefield", "combat"].includes(destination)) {
          addSummoningSicknessCounter(member);
        }
        const owner = playerState(room, member.ownerId);
        if (destination === "library") {
          if (!owner.library.includes(member.gameId)) owner.library.push(member.gameId);
        } else {
          owner.library = owner.library.filter((id) => id !== member.gameId);
        }
      }
      if (destination !== "battlefield") {
        for (const member of movingMembers) {
          member.groupId = null;
          member.groupOrder = null;
        }
      }
      if (destination === "stack") {
        beginStackPriority(game, userId);
      } else if (movingFromStack) {
        game.flow.stackPassCount = 0;
        game.flow.stackResolutionReadyId = null;
        game.flow.priorityPlayerId = game.flow.activePlayerId;
        if (topStackCard(game)) {
          game.flow.priorityKind = "stack";
          game.flow.priorityWindowDurationOverrideMs = null;
          game.flow.priorityDeadlineAt = Date.now() + stackPriorityWindowMs;
        } else {
          game.flow.priorityKind = "phase";
          game.flow.priorityWindowDurationOverrideMs = null;
          game.flow.priorityDeadlineAt = null;
        }
      }
      break;
    }
    case "tap":
    case "face-down": {
      const card = findCard(game, action.gameId);
      if (!card || card.ownerId !== userId) throw new Error("This card is not yours.");
      if (action.type === "tap" && !cardAttributeZones.has(card.zone)) {
        throw new Error("Card attributes can only be changed in play areas.");
      }
      if (action.type === "face-down" && !faceDownZones.has(card.zone)) {
        throw new Error("Face-down state can only be changed in hand, play areas, or exile.");
      }
      const value = action.type === "tap" ? action.tapped : action.faceDown;
      if (typeof value !== "boolean") throw new Error("Invalid card state.");
      if (action.type === "tap") card.tapped = value;
      else card.faceDown = value;
      break;
    }
    case "face": {
      const card = findCard(game, action.gameId);
      if (!card || card.ownerId !== userId || !Number.isInteger(action.faceIndex) ||
        action.faceIndex < 0 || action.faceIndex >= (card.faces?.length || 1)) {
        throw new Error("Invalid card face.");
      }
      if (!faceChangeZones.has(card.zone)) throw new Error("Card faces can only be changed in hand or play areas.");
      if (card.faceIndex !== action.faceIndex && card.damageAssignment) {
        card.damageAssignment = null;
      }
      card.faceIndex = action.faceIndex;
      break;
    }
    case "counter": {
      const card = findCard(game, action.gameId);
      const kind = action.kind || "standard";
      if (!card || card.ownerId !== userId || !isValidCounterName(action.name, kind) ||
        ![-1, 1].includes(action.amount)) {
        throw new Error("Invalid counter change.");
      }
      if (!cardAttributeZones.has(card.zone)) throw new Error("Counters can only be changed in play areas.");
      const name = action.name;
      const counter = card.counters.find((item) => item.name.toLowerCase() === name.toLowerCase() && (item.kind || "standard") === kind);
      const isDefenseCounter = kind === "standard" && name.toLowerCase() === "defense";
      if (isSummoningSicknessCounter({ name, kind })) {
        if (action.amount < 0) removeSummoningSicknessCounter(card);
        else addSummoningSicknessCounter(card);
      } else if (counter) {
        if (isDefenseCounter && counter.count + action.amount < 0) {
          throw new Error("Defense counters cannot be negative.");
        }
        counter.count += action.amount;
        if (counter.count <= 0 && !isDefenseCounter) card.counters = card.counters.filter((item) => item !== counter);
      } else if (action.amount > 0) {
        card.counters.push({ name, kind, count: 1 });
      }
      if (card.damageAssignment) {
        card.damageAssignment = null;
      }
      break;
    }
    case "combat-target": {
      const attacker = findCard(game, action.gameId);
      if (!attacker || attacker.ownerId !== userId || attacker.zone !== "combat" ||
        attacker.controllerId !== game.flow.activePlayerId || userId !== game.flow.activePlayerId ||
        !/\bCreature\b/i.test(attacker.typeLine || "") || typeof action.targetId !== "string") {
        throw new Error("Only an active player's attacking creature can choose an attack target.");
      }
      if (action.targetId === "") {
        attacker.attackTargetId = null;
        attacker.damageAssignment = null;
        break;
      }
      const opponent = game.players.find((state) => state.userId !== userId);
      const targetPlayerId = action.targetId.startsWith("player:")
        ? action.targetId.slice("player:".length)
        : null;
      const targetCard = targetPlayerId ? null : findCard(game, action.targetId);
      const validPlayer = opponent && targetPlayerId === opponent.userId;
      const validPlaneswalker = targetCard && targetCard.controllerId === opponent?.userId &&
        ["battlefield", "combat"].includes(targetCard.zone) && /\bPlaneswalker\b/i.test(targetCard.typeLine || "");
      const validBattle = targetCard && targetCard.defenderId === opponent?.userId &&
        ["battlefield", "combat"].includes(targetCard.zone) && !targetCard.faceDown && isBattleCard(targetCard);
      if (!validPlayer && !validPlaneswalker && !validBattle) {
        throw new Error("Choose an opposing player, planeswalker, or Battle as the target.");
      }
      attacker.attackTargetId = action.targetId;
      attacker.damageAssignment = null;
      break;
    }
    case "battle-defender": {
      const battle = findCard(game, action.gameId);
      const opponent = game.players.find((state) => state.userId !== userId);
      if (!battle || battle.ownerId !== userId || !isBattleCard(battle) ||
        !["hand", "stack"].includes(battle.zone) || typeof action.defenderId !== "string" ||
        (action.defenderId && action.defenderId !== opponent?.userId)) {
        throw new Error("Choose an opposing player as the Battle's defender.");
      }
      battle.defenderId = action.defenderId || null;
      break;
    }
    case "stack-target": {
      const stackCard = findCard(game, action.gameId);
      if (!stackCard || stackCard.ownerId !== userId || stackCard.zone !== "stack" ||
        typeof action.targetId !== "string") {
        throw new Error("Only your spell on the stack can choose a target.");
      }
      if (action.targetId === "") {
        stackCard.stackTargetId = null;
        break;
      }
      const targetPlayerId = action.targetId.startsWith("player:")
        ? action.targetId.slice("player:".length)
        : null;
      const targetCard = targetPlayerId ? null : findCard(game, action.targetId);
      const validPlayer = targetPlayerId && game.players.some((playerState) => playerState.userId === targetPlayerId);
      const validPermanent = targetCard && ["battlefield", "combat"].includes(targetCard.zone) &&
        !targetCard.faceDown && /\b(?:Artifact|Battle|Creature|Enchantment|Land|Planeswalker)\b/i.test(targetCard.typeLine || "");
      if (!validPlayer && !validPermanent) {
        throw new Error("Choose a player or a face-up permanent on the battlefield as the target.");
      }
      stackCard.stackTargetId = action.targetId;
      break;
    }
    case "activate-ability": {
      const source = findCard(game, action.gameId);
      if (!source || source.ownerId !== userId || source.controllerId !== userId ||
        !["battlefield", "combat"].includes(source.zone) || source.faceDown ||
        typeof source.oracleText !== "string" || !source.oracleText.trim()) {
        throw new Error("Choose your face-up permanent with oracle text to activate an ability.");
      }
      const ability = {
        ...source,
        gameId: randomUUID(),
        name: `${source.name} - Ability`,
        typeLine: "Ability",
        ownerId: userId,
        controllerId: userId,
        zone: "stack",
        isAbility: true,
        abilitySourceId: source.gameId,
        tapped: false,
        counters: [],
        attackTargetId: null,
        stackTargetId: null,
        blockedAttackerId: null,
        damageAssignment: null,
        markedDamage: 0,
        groupId: null,
        groupOrder: null,
        position: null,
        stackOrder: ++game.nextStackOrder
      };
      game.cards.push(ability);
      beginStackPriority(game, userId);
      break;
    }
    case "resolve-ability": {
      const top = topStackCard(game);
      if (!top?.isAbility || top.gameId !== action.gameId) {
        throw new Error("Only the top ability on the stack can be resolved.");
      }
      removeGameCard(game, top);
      const nextTop = topStackCard(game);
      game.flow.stackPassCount = 0;
      game.flow.priorityPlayerId = game.flow.activePlayerId;
      game.flow.priorityKind = nextTop ? "stack" : "phase";
      game.flow.priorityWindowDurationOverrideMs = null;
      game.flow.priorityDeadlineAt = nextTop ? Date.now() + stackPriorityWindowMs : null;
      game.flow.stackResolutionReadyId = null;
      break;
    }
    case "combat-block": {
      const blocker = findCard(game, action.gameId);
      const attacker = findCard(game, action.attackerId);
      if (!blocker || blocker.ownerId !== userId || blocker.zone !== "combat" ||
        blocker.controllerId === game.flow.activePlayerId || !/\bCreature\b/i.test(blocker.typeLine || "") ||
        !attacker || attacker.zone !== "combat" || attacker.controllerId !== game.flow.activePlayerId ||
        !/\bCreature\b/i.test(attacker.typeLine || "") || typeof action.attackerId !== "string") {
        throw new Error("Choose an attacking creature to block.");
      }
      if (blocker.blockedAttackerId && blocker.blockedAttackerId !== attacker.gameId) {
        throw new Error("A creature can block only one attacker.");
      }
      const previousAttacker = findCard(game, blocker.blockedAttackerId);
      if (previousAttacker && previousAttacker.gameId !== attacker.gameId) previousAttacker.damageAssignment = null;
      blocker.blockedAttackerId = attacker.gameId;
      attacker.damageAssignment = null;
      break;
    }
    case "combat-unblock": {
      const blocker = findCard(game, action.gameId);
      if (!blocker || blocker.ownerId !== userId || !blocker.blockedAttackerId) {
        throw new Error("This creature is not blocking an attacker.");
      }
      const attacker = findCard(game, blocker.blockedAttackerId);
      if (attacker) attacker.damageAssignment = null;
      blocker.blockedAttackerId = null;
      break;
    }
    case "combat-damage": {
      const attacker = findCard(game, action.gameId);
      const allocations = action.blockers;
      const targetAmount = action.targetAmount;
      if (!attacker || attacker.ownerId !== userId || attacker.zone !== "combat" ||
        attacker.controllerId !== userId || !attacker.attackTargetId ||
        !/\bCreature\b/i.test(attacker.typeLine || "") ||
        !Array.isArray(allocations) || !Number.isInteger(targetAmount) || targetAmount < 0) {
        throw new Error("Invalid combat damage assignment.");
      }
      const currentAttackerPower = currentPower(attacker);
      if (currentAttackerPower === null) throw new Error("This creature does not have a numeric power for damage assignment.");
      const blockers = game.cards.filter((card) => card.zone === "combat" && card.blockedAttackerId === attacker.gameId);
      const allocationIds = new Set();
      let assignedTotal = targetAmount;
      for (const allocation of allocations) {
        if (!allocation || typeof allocation.gameId !== "string" || allocationIds.has(allocation.gameId) ||
          !Number.isInteger(allocation.amount) || allocation.amount < 0 ||
          !blockers.some((blocker) => blocker.gameId === allocation.gameId)) {
          throw new Error("Invalid blocker damage assignment.");
        }
        allocationIds.add(allocation.gameId);
        assignedTotal += allocation.amount;
      }
      if (allocationIds.size !== blockers.length) throw new Error("Assign damage for every blocking creature.");
      if (assignedTotal > currentAttackerPower) throw new Error("Assigned damage cannot exceed the creature's current power.");
      const targetPlayerId = attacker.attackTargetId.startsWith("player:")
        ? attacker.attackTargetId.slice("player:".length)
        : null;
      const targetPlayer = targetPlayerId ? playerState(room, targetPlayerId) : null;
      const targetCard = targetPlayerId ? null : findCard(game, attacker.attackTargetId);
      const opponentId = game.players.find((state) => state.userId !== userId)?.userId;
      const validPlayerTarget = targetPlayer && targetPlayer.userId !== userId;
      const validPlaneswalkerTarget = targetCard && targetCard.controllerId !== userId &&
        ["battlefield", "combat"].includes(targetCard.zone) &&
        /\bPlaneswalker\b/i.test(targetCard.typeLine || "");
      const validBattleTarget = targetCard && targetCard.defenderId === opponentId &&
        ["battlefield", "combat"].includes(targetCard.zone) && !targetCard.faceDown && isBattleCard(targetCard);
      if (!validPlayerTarget && !validPlaneswalkerTarget && !validBattleTarget) {
        throw new Error("The combat damage target is no longer valid.");
      }

      if (validPlayerTarget) targetPlayer.life -= targetAmount;
      else if (validPlaneswalkerTarget) applyLoyaltyDamage(targetCard, targetAmount);
      else applyBattleDamage(targetCard, targetAmount);

      for (const allocation of allocations) {
        const blocker = blockers.find((card) => card.gameId === allocation.gameId);
        blocker.markedDamage += allocation.amount;
        const blockerPower = currentPower(blocker);
        if (blockerPower !== null) attacker.markedDamage += Math.max(0, blockerPower);
        blocker.zone = "battlefield";
        blocker.blockedAttackerId = null;
        blocker.damageAssignment = null;
      }
      attacker.zone = "battlefield";
      attacker.attackTargetId = null;
      attacker.damageAssignment = null;
      break;
    }
    case "group": {
      const first = findCard(game, action.firstId);
      const second = findCard(game, action.secondId);
      const crossOwnerAttachment = first && second &&
        first.ownerId === userId && second.ownerId !== userId &&
        first.zone === "battlefield" && second.zone === "battlefield" &&
        second.controllerId !== userId;
      if (!first || !second || first.ownerId !== userId ||
        (second.ownerId !== userId && !crossOwnerAttachment) ||
        first.zone !== "battlefield" || second.zone !== "battlefield" ||
        first.gameId === second.gameId) {
        throw new Error("These cards cannot be grouped.");
      }
      const members = groupMembers(game, second);
      const groupId = second.groupId || randomUUID();
      if (!second.groupId) {
        second.groupId = groupId;
        second.groupOrder = 0;
      }
      const previousGroupId = first.groupId;
      first.groupId = null;
      first.groupOrder = null;
      if (previousGroupId && previousGroupId !== groupId) {
        const remaining = game.cards.filter((item) => item.groupId === previousGroupId);
        if (remaining.length === 1) {
          remaining[0].groupId = null;
          remaining[0].groupOrder = null;
        }
      }
      if (first.zone !== second.zone) clearCombatLinksForCard(game, first);
      moveGameCardToZone(first, second.zone);
      first.controllerId = second.controllerId || second.ownerId;
      first.groupId = groupId;
      first.groupOrder = Math.max(0, ...members.map((item) => item.groupOrder ?? 0)) + 1;
      break;
    }
    case "ungroup": {
      const card = findCard(game, action.gameId);
      if (!card || card.ownerId !== userId || !card.groupId) throw new Error("This card is not grouped.");
      const groupId = card.groupId;
      card.groupId = null;
      card.groupOrder = null;
      const remaining = game.cards.filter((item) => item.groupId === groupId);
      if (remaining.length === 1) {
        remaining[0].groupId = null;
        remaining[0].groupOrder = null;
      }
      break;
    }
    default:
      throw new Error("Unsupported game action.");
  }

  if (action.type !== "flow-pass-priority" && action.type !== "flow-hold-priority" &&
    game.flow.priorityKind === "stack") {
    game.flow.stackPassCount = 0;
    game.flow.stackResolutionReadyId = null;
  }
  if (action.type !== "flow-pass-priority" && action.type !== "flow-hold-priority") {
    const addedStackItem = game.nextStackOrder > initialStackOrder;
    if (!addedStackItem) extendStackPriorityWindow(game, userId);
    refreshPriorityWindow(room, userId);
  }
  if (!gameWasStarted && game.flow.started) {
    room.gameHistory = [];
  } else if (previousGame) {
    recordGameHistory(room, previousGame);
  }
  room.revision += 1;
  room.lastActivity = Date.now();
  room.result = makeGameResult(room);
  if (room.result) room.status = "closed";
}

function roomSummary(room, viewerId) {
  if (room.game) return publicState(room, viewerId);
  return {
    code: room.code,
    status: room.status,
    revision: room.revision,
    format: room.format,
    players: Object.values(room.players).map((player) => ({
      id: player.userId,
      username: player.username,
      isSelf: player.userId === viewerId,
      connected: Boolean(player.socketId),
      deckName: player.deck?.name || ""
    })),
    game: null
  };
}

function broadcastRoom(io, room) {
  for (const player of Object.values(room.players)) {
    if (player.socketId) io.to(player.socketId).emit("room:state", roomSummary(room, player.userId));
  }
}

function clearPriorityTimer(room) {
  if (room.priorityTimer) clearTimeout(room.priorityTimer);
  room.priorityTimer = null;
  room.priorityTimerDeadline = null;
}

function syncPriorityTimer(io, room) {
  if (room.pendingUndo) {
    clearPriorityTimer(room);
    return;
  }
  const deadline = room.game?.flow?.priorityDeadlineAt;
  if (!deadline) {
    clearPriorityTimer(room);
    return;
  }
  if (room.priorityTimer && room.priorityTimerDeadline === deadline) return;

  clearPriorityTimer(room);
  room.priorityTimerDeadline = deadline;
  room.priorityTimer = setTimeout(() => {
    room.priorityTimer = null;
    room.priorityTimerDeadline = null;
    queueRoomMutation(room, async () => {
      const previous = captureRoomState(room);
      if (!expirePriorityWindow(room)) {
        syncPriorityTimer(io, room);
        return;
      }
      try {
        await persistGameRoom(room);
      } catch (error) {
        restoreRoomState(room, previous);
        clearPriorityTimer(room);
        logError("multiplayer.game_state_save_failed", error, { roomCode: room.code });
        return;
      }
      broadcastRoom(io, room);
      syncPriorityTimer(io, room);
    }).catch((error) => {
      logError("multiplayer.priority_timeout_failed", error, { roomCode: room.code });
    });
  }, Math.max(0, deadline - Date.now()));
  room.priorityTimer.unref();
}

function rememberPlayers(room) {
  const ids = Object.keys(room.players);
  if (ids.length !== 2) return;
  Promise.all(ids.map((id, index) =>
    User.updateOne({ _id: id }, { $addToSet: { recentOpponents: ids[1 - index] } })
  )).catch((error) => logError("multiplayer.recent_opponents_save_failed", error));
}

function attachMultiplayer(io) {
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== "string") return next(new Error("Sign in to play online."));
    let payload;
    try {
      payload = jwt.verify(token, jwtSecret);
    } catch {
      return next(new Error("Your session has expired. Please sign in again."));
    }
    if (typeof payload !== "object" || typeof payload.sub !== "string") {
      return next(new Error("Your session is invalid. Please sign in again."));
    }
    try {
      const user = await User.findById(payload.sub).select("username").lean();
      if (!user) return next(new Error("Your account no longer exists."));
      socket.data.player = { userId: user._id.toString(), username: user.username };
      return next();
    } catch (error) {
      logError("multiplayer.connection_authentication_failed", error);
      return next(new Error("Could not authenticate your connection."));
    }
  });

  io.on("connection", (socket) => {
    const reply = (ack, result) => {
      if (typeof ack === "function") ack(result);
    };
    const currentPlayer = socket.data.player;
    socket.on("room:create", async (payload = {}, ack) => {
      const deckId = payload && typeof payload === "object" ? payload.deckId : "";
      const format = payload && typeof payload === "object" ? payload.format : "";
      let reserved = false;
      try {
        if (userRooms.has(currentPlayer.userId) || pendingRoomUsers.has(currentPlayer.userId)) {
          throw new MultiplayerError("You already have an active game.");
        }
        if (!mongoose.isValidObjectId(deckId)) throw new MultiplayerError("Choose one of your saved decks.");
        if (!["constructed", "commander"].includes(format)) {
          throw new MultiplayerError("Choose a game format.");
        }
        pendingRoomUsers.add(currentPlayer.userId);
        reserved = true;
        const deck = await loadPlayerDeck(deckId, currentPlayer.userId);
        if (!deck) throw new MultiplayerError("Choose one of your saved decks.");
        let code;
        do {
          code = randomBytes(4).toString("hex").toUpperCase();
        } while (rooms.has(code));
        const player = { ...currentPlayer, socketId: socket.id, deck };
        const room = {
          code,
          gameId: randomUUID(),
          format,
          players: { [currentPlayer.userId]: player },
          status: "waiting",
          result: null,
          game: null,
          gameHistory: [],
          pendingUndo: null,
          priorityTimer: null,
          priorityTimerDeadline: null,
          revision: 0,
          lastActivity: Date.now(),
          mutationQueue: Promise.resolve()
        };
        rooms.set(code, room);
        userRooms.set(currentPlayer.userId, code);
        await socket.join(code);
        reply(ack, { ok: true, state: roomSummary(room, currentPlayer.userId) });
        broadcastRoom(io, room);
      } catch (error) {
        reply(ack, { ok: false, error: getRoomError(error, "Could not create a game right now.") });
      } finally {
        if (reserved) pendingRoomUsers.delete(currentPlayer.userId);
      }
    });

    socket.on("room:join", async (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      let reserved = false;
      try {
        const roomCode = typeof code === "string" ? code.trim().toUpperCase() : "";
        const room = rooms.get(roomCode);
        if (!room || room.status === "closed") throw new MultiplayerError("That game is no longer available.");
        if (room.players[currentPlayer.userId]) throw new MultiplayerError("You are already in this game. Reconnect instead.");
        if (Object.keys(room.players).length >= 2) throw new MultiplayerError("That game already has two players.");
        if (userRooms.has(currentPlayer.userId) || pendingRoomUsers.has(currentPlayer.userId)) {
          throw new MultiplayerError("You already have an active game.");
        }
        pendingRoomUsers.add(currentPlayer.userId);
        reserved = true;
        room.players[currentPlayer.userId] = { ...currentPlayer, socketId: socket.id, deck: null };
        room.lastActivity = Date.now();
        userRooms.set(currentPlayer.userId, room.code);
        await socket.join(room.code);
        reply(ack, { ok: true, state: roomSummary(room, currentPlayer.userId) });
        broadcastRoom(io, room);
      } catch (error) {
        reply(ack, { ok: false, error: getRoomError(error, "Could not join that game right now.") });
      } finally {
        if (reserved) pendingRoomUsers.delete(currentPlayer.userId);
      }
    });

    socket.on("room:find-active", (payload = {}, ack) => {
      const roomCode = userRooms.get(currentPlayer.userId);
      const room = rooms.get(roomCode);
      const player = room?.players[currentPlayer.userId];
      if (!room || room.status === "closed" || !player) {
        if (roomCode) userRooms.delete(currentPlayer.userId);
        return reply(ack, { ok: true, room: null });
      }
      reply(ack, { ok: true, room: roomSummary(room, currentPlayer.userId) });
    });

    socket.on("room:resume", async (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      const room = rooms.get(typeof code === "string" ? code.trim().toUpperCase() : "");
      const player = room?.players[currentPlayer.userId];
      if (!room || !player) {
        logError("multiplayer.room.resume_failed", !room ? "Room not found in active server state." : "Authenticated user is not a member of the room.", {
          reason: !room ? "room_not_found" : "player_not_in_room"
        });
        return reply(ack, { ok: false, error: "That game can no longer be resumed." });
      }
      try {
        await queueRoomMutation(room, async () => {
          const oldSocketId = player.socketId;
          const oldLastActivity = room.lastActivity;
          player.socketId = socket.id;
          room.lastActivity = Date.now();
          try {
            await persistGameRoom(room);
          } catch (error) {
            player.socketId = oldSocketId;
            room.lastActivity = oldLastActivity;
            throw new GamePersistenceError(error);
          }
          userRooms.set(currentPlayer.userId, room.code);
          await socket.join(room.code);
          syncPriorityTimer(io, room);
          reply(ack, { ok: true, state: roomSummary(room, currentPlayer.userId) });
          broadcastRoom(io, room);
        });
      } catch (error) {
        replyToMutationError(error, ack, "Could not resume that game.");
      }
    });

    socket.on("room:select-deck", async (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      const deckId = payload && typeof payload === "object" ? payload.deckId : "";
      try {
        const room = rooms.get(typeof code === "string" ? code.trim().toUpperCase() : "");
        const player = room?.players[currentPlayer.userId];
        if (!room || !player) throw new MultiplayerError("You are not in that game.");
        if (room.game) throw new MultiplayerError("Decks cannot be changed after the game starts.");
        if (!mongoose.isValidObjectId(deckId)) throw new MultiplayerError("Choose one of your saved decks.");
        const deck = await loadPlayerDeck(deckId, currentPlayer.userId);
        if (!deck) throw new MultiplayerError("Choose one of your saved decks.");
        if (room.game) throw new MultiplayerError("Decks cannot be changed after the game starts.");
        player.deck = deck;
        room.lastActivity = Date.now();
        if (Object.keys(room.players).length === 2 && Object.values(room.players).every((item) => item.deck)) {
          startGame(room);
          rememberPlayers(room);
        }
        reply(ack, { ok: true, state: roomSummary(room, currentPlayer.userId) });
        broadcastRoom(io, room);
      } catch (error) {
        reply(ack, { ok: false, error: getRoomError(error, "Could not select that deck right now.") });
      }
    });

    socket.on("game:action", async (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      const action = payload && typeof payload === "object" ? payload.action : null;
      const room = rooms.get(typeof code === "string" ? code.trim().toUpperCase() : "");
      if (!room || !room.players[currentPlayer.userId]) {
        return reply(ack, { ok: false, error: "You are not in that game." });
      }
      try {
        await queueRoomMutation(room, async () => {
          await persistMutation(room, () => applyAction(room, currentPlayer.userId, action));
          if (room.status === "closed") {
            clearPriorityTimer(room);
            reply(ack, { ok: true, state: roomSummary(room, currentPlayer.userId) });
            broadcastRoom(io, room);
            for (const player of Object.values(room.players)) userRooms.delete(player.userId);
            io.in(room.code).socketsLeave(room.code);
            rooms.delete(room.code);
            return;
          }
          syncPriorityTimer(io, room);
          reply(ack, { ok: true });
          broadcastRoom(io, room);
        });
      } catch (error) {
        replyToMutationError(error, ack, "Could not apply that game action.");
      }
    });

    socket.on("game:undo-request", async (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      const actionCount = payload && typeof payload === "object" ? payload.actionCount : null;
      const expectedRevision = payload && typeof payload === "object" ? payload.expectedRevision : null;
      try {
        const room = rooms.get(typeof code === "string" ? code.trim().toUpperCase() : "");
        if (!room || !room.players[currentPlayer.userId]) throw new Error("You are not in that game.");
        await queueRoomMutation(room, async () => {
          if (expectedRevision !== room.revision) throw new Error("The game changed. Preview the rewind again.");
          await persistMutation(room, () => requestUndo(room, currentPlayer.userId, actionCount));
          syncPriorityTimer(io, room);
          reply(ack, { ok: true, state: roomSummary(room, currentPlayer.userId) });
          broadcastRoom(io, room);
        });
      } catch (error) {
        replyToMutationError(error, ack, "Could not request a rewind.");
      }
    });

    socket.on("game:undo-preview", (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      const actionCount = payload && typeof payload === "object" ? payload.actionCount : null;
      try {
        const room = rooms.get(typeof code === "string" ? code.trim().toUpperCase() : "");
        if (!room || !room.players[currentPlayer.userId]) throw new Error("You are not in that game.");
        reply(ack, { ok: true, preview: getUndoPreview(room, currentPlayer.userId, actionCount) });
      } catch (error) {
        reply(ack, { ok: false, error: error.message || "Could not preview that rewind." });
      }
    });

    socket.on("game:undo-response", async (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      const accept = payload && typeof payload === "object" ? payload.accept : null;
      try {
        const room = rooms.get(typeof code === "string" ? code.trim().toUpperCase() : "");
        if (!room || !room.players[currentPlayer.userId]) throw new Error("You are not in that game.");
        await queueRoomMutation(room, async () => {
          await persistMutation(room, () => respondToUndo(room, currentPlayer.userId, accept));
          syncPriorityTimer(io, room);
          reply(ack, { ok: true, state: roomSummary(room, currentPlayer.userId) });
          broadcastRoom(io, room);
        });
      } catch (error) {
        replyToMutationError(error, ack, "Could not respond to the rewind request.");
      }
    });

    socket.on("game:look", async (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      const action = payload && typeof payload === "object" ? payload.action : null;
      try {
        const room = rooms.get(typeof code === "string" ? code.trim().toUpperCase() : "");
        if (!room || !room.players[currentPlayer.userId]) throw new Error("You are not in that game.");
        const count = payload && typeof payload === "object" ? payload.count : null;
        let cards;
        await queueRoomMutation(room, async () => {
          const revision = room.revision;
          await persistMutation(room, () => {
            cards = peekLibrary(room, currentPlayer.userId, action, count);
          });
          if (room.revision !== revision) {
            syncPriorityTimer(io, room);
            broadcastRoom(io, room);
          }
        });
        reply(ack, { ok: true, cards });
      } catch (error) {
        replyToMutationError(error, ack, "Could not look at the top card.");
      }
    });

    socket.on("game:search", async (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      try {
        const room = rooms.get(typeof code === "string" ? code.trim().toUpperCase() : "");
        if (!room || !room.players[currentPlayer.userId]) throw new Error("You are not in that game.");
        let cards;
        await queueRoomMutation(room, async () => {
          const revision = room.revision;
          await persistMutation(room, () => {
            cards = searchLibrary(room, currentPlayer.userId);
          });
          if (room.revision !== revision) {
            syncPriorityTimer(io, room);
            broadcastRoom(io, room);
          }
        });
        reply(ack, { ok: true, cards });
      } catch (error) {
        replyToMutationError(error, ack, "Could not search your library.");
      }
    });

    socket.on("room:leave", async (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      const roomCode = typeof code === "string" ? code.trim().toUpperCase() : "";
      const room = rooms.get(roomCode);
      if (!room || !room.players[currentPlayer.userId]) return reply(ack, { ok: true });
      try {
        await queueRoomMutation(room, async () => {
          await MultiplayerGame.deleteOne({ code: room.code });
          room.status = "closed";
          clearPriorityTimer(room);
          broadcastRoom(io, room);
          for (const player of Object.values(room.players)) userRooms.delete(player.userId);
          io.in(room.code).socketsLeave(room.code);
          rooms.delete(room.code);
          reply(ack, { ok: true });
        });
      } catch (error) {
        logError("multiplayer.game_state_delete_failed", error, { roomCode: room.code });
        reply(ack, { ok: false, error: "Could not close the game. Please try again." });
      }
    });

    socket.on("disconnect", () => {
      const roomCode = userRooms.get(currentPlayer.userId);
      const room = rooms.get(roomCode);
      const player = room?.players[currentPlayer.userId];
      if (player?.socketId === socket.id) {
        player.socketId = null;
        broadcastRoom(io, room);
      }
    });
  });

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) {
      if (now - room.lastActivity < roomLifetimeMs) continue;
      clearPriorityTimer(room);
      for (const userId of Object.keys(room.players)) userRooms.delete(userId);
      rooms.delete(code);
      MultiplayerGame.deleteOne({ code }).catch((error) => {
        logError("multiplayer.expired_game_delete_failed", error, { roomCode: code });
      });
    }
  }, 15 * 60 * 1000);
  cleanup.unref();
}

module.exports = {
  attachMultiplayer,
  applyAction,
  makeGameResult,
  persistGameResult,
  expirePriorityWindow,
  getUndoPreview,
  peekLibrary,
  publicState,
  restoreActiveGames,
  restorePersistedRoom,
  persistedRoomData,
  searchLibrary,
  requestUndo,
  respondToUndo,
  startGame
};
