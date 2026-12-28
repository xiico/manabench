const test = require("node:test");
const assert = require("node:assert/strict");
const DeckGameResult = require("../src/models/DeckGameResult");
const MultiplayerGame = require("../src/models/MultiplayerGame");
const {
  applyAction,
  expirePriorityWindow,
  getUndoPreview,
  makeGameResult,
  persistGameResult,
  peekLibrary,
  persistedRoomData,
  publicState,
  requestUndo,
  restorePersistedRoom,
  respondToUndo,
  searchLibrary,
  startGame
} = require("../src/multiplayer");

function createRoom() {
  const cards = (prefix) => [
    {
      scryfallId: `${prefix}-one`,
      name: `${prefix} One`,
      imageUrl: `https://cards.example/${prefix}-one.jpg`,
      typeLine: "Creature",
      oracleText: "",
      faces: [],
      quantity: 2,
      isCommander: false
    }
  ];
  return {
    code: "A1B2C3D4",
    gameId: "game-1",
    status: "waiting",
    revision: 0,
    players: {
      alpha: {
        userId: "alpha",
        username: "Alpha",
        socketId: "socket-alpha",
        deck: { name: "Alpha deck", cards: cards("Alpha") }
      },
      bravo: {
        userId: "bravo",
        username: "Bravo",
        socketId: "socket-bravo",
        deck: { name: "Bravo deck", cards: cards("Bravo") }
      }
    }
  };
}

function startReadyGame(room) {
  startGame(room);
  for (const player of room.game.players) {
    player.openingHandDrawn = true;
    player.openingHandKept = true;
  }
}

function advanceToNextFlowStep(room) {
  const { flow } = room.game;
  if (!flow.priorityPlayerId) {
    applyAction(room, flow.activePlayerId, { type: "flow-advance" });
    return;
  }
  const startingStepIndex = flow.stepIndex;
  applyAction(room, flow.priorityPlayerId, { type: "flow-pass-priority" });
  if (room.game.flow.stepIndex === startingStepIndex) {
    applyAction(room, room.game.flow.priorityPlayerId, { type: "flow-pass-priority" });
  }
}

test("a multiplayer room keeps its selected format after creation", () => {
  const room = createRoom();
  room.format = "constructed";
  room.players.alpha.deck.cards[0].isCommander = true;

  startReadyGame(room);

  assert.equal(room.game.format, "constructed");
  assert.throws(
    () => applyAction(room, "alpha", { type: "format", format: "commander" }),
    /cannot be changed after room creation/
  );
  assert.equal(room.game.format, "constructed");
});

test("a commander format starts both players at 40 life", () => {
  const room = createRoom();
  room.format = "commander";

  startReadyGame(room);

  assert.deepEqual(room.game.players.map((player) => player.life), [40, 40]);
});

test("life below one closes the game and publishes the winner and loser", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.players.find((player) => player.userId === "alpha").life = 1;

  applyAction(room, "alpha", { type: "life", amount: 0 });
  assert.equal(room.status, "ready");

  applyAction(room, "alpha", { type: "life", amount: -1 });

  assert.equal(room.status, "closed");
  assert.deepEqual(publicState(room, "bravo").result, {
    outcome: "win",
    winner: { id: "bravo", username: "Bravo", deckName: "Bravo deck" },
    loser: { id: "alpha", username: "Alpha", deckName: "Alpha deck" }
  });
  assert.throws(() => applyAction(room, "bravo", { type: "life", amount: -1 }), /game is not ready/);
});

test("multiple players below one life are classified as a draw", () => {
  const room = createRoom();
  startReadyGame(room);
  for (const player of room.game.players) player.life = 0;

  assert.deepEqual(makeGameResult(room), { outcome: "draw", winner: null, loser: null });
});

test("finishing a game records each deck result and removes its active database entry", async () => {
  const room = createRoom();
  room.players.alpha.deck._id = "deck-alpha";
  room.players.bravo.deck._id = "deck-bravo";
  startReadyGame(room);
  room.game.players.find((player) => player.userId === "alpha").life = 1;
  applyAction(room, "alpha", { type: "life", amount: -1 });

  const originalBulkWrite = DeckGameResult.bulkWrite;
  const originalDeleteOne = MultiplayerGame.deleteOne;
  try {
    let writes;
    let removedFilter;
    DeckGameResult.bulkWrite = async (operations, options) => {
      assert.deepEqual(options, { ordered: false });
      writes = operations;
    };
    MultiplayerGame.deleteOne = async (filter) => { removedFilter = filter; };

    await persistGameResult(room);

    assert.deepEqual(writes.map(({ updateOne }) => ({
      filter: updateOne.filter,
      result: updateOne.update.$setOnInsert.outcome
    })), [
      { filter: { gameId: room.gameId, deckId: "deck-alpha" }, result: "loss" },
      { filter: { gameId: room.gameId, deckId: "deck-bravo" }, result: "win" }
    ]);
    assert.deepEqual(removedFilter, { code: room.code });
  } finally {
    DeckGameResult.bulkWrite = originalBulkWrite;
    MultiplayerGame.deleteOne = originalDeleteOne;
  }
});

test("combat damage below one life completes the game", () => {
  const room = createRoom();
  startReadyGame(room);
  const attacker = room.game.cards.find((card) => card.ownerId === "alpha");
  attacker.zone = "combat";
  attacker.controllerId = "alpha";
  attacker.typeLine = "Creature";
  attacker.power = "1";
  attacker.attackTargetId = "player:bravo";
  room.game.flow.started = true;
  room.game.flow.activePlayerId = "alpha";
  room.game.flow.priorityPlayerId = "alpha";
  room.game.players.find((player) => player.userId === "bravo").life = 1;

  applyAction(room, "alpha", {
    type: "combat-damage",
    gameId: attacker.gameId,
    targetAmount: 1,
    blockers: []
  });

  assert.equal(room.status, "closed");
  assert.equal(room.result.winner.id, "alpha");
  assert.equal(room.result.loser.id, "bravo");
});

test("a deck with a commander defaults to commander format and 40 life", () => {
  const room = createRoom();
  room.players.alpha.deck.cards[0].isCommander = true;

  startReadyGame(room);

  assert.equal(room.game.format, "commander");
  assert.deepEqual(room.game.players.map((player) => player.life), [40, 40]);
});

test("commander tax can be tracked manually in two-generic-mana increments", () => {
  const room = createRoom();
  startReadyGame(room);

  applyAction(room, "alpha", { type: "commander-tax", amount: 2 });
  assert.equal(room.game.players.find((player) => player.userId === "alpha").commanderTax, 2);
  assert.equal(publicState(room, "bravo").players.find((player) => player.id === "alpha").commanderTax, 2);

  applyAction(room, "alpha", { type: "commander-tax", amount: -2 });
  assert.equal(room.game.players.find((player) => player.userId === "alpha").commanderTax, 0);
  assert.throws(() => applyAction(room, "alpha", { type: "commander-tax", amount: -2 }), /Invalid commander tax change/);
  assert.throws(() => applyAction(room, "alpha", { type: "commander-tax", amount: 1 }), /Invalid commander tax change/);
});

test("online draw counter tracks drawn cards and resets at the end of a turn", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  room.game.flow.activePlayerId = "alpha";
  room.game.flow.priorityPlayerId = "alpha";
  room.game.flow.stepIndex = 2;

  applyAction(room, "alpha", { type: "draw", count: 7 });
  assert.equal(publicState(room, "alpha").players.find((player) => player.isSelf).cardsDrawnThisTurn, 2);
  assert.equal(publicState(room, "bravo").players.find((player) => player.id === "alpha").cardsDrawnThisTurn, 2);

  applyAction(room, "alpha", { type: "flow-end-turn" });
  assert.equal(publicState(room, "alpha").players.find((player) => player.isSelf).cardsDrawnThisTurn, 0);
});

test("private hands, libraries, and face-down cards stay hidden from the opponent", () => {
  const room = createRoom();
  startReadyGame(room);

  applyAction(room, "alpha", { type: "draw", count: 1 });
  const bravoView = publicState(room, "bravo");
  assert.equal(bravoView.players.find((player) => player.isSelf).handCount, 0);
  assert.equal(bravoView.players.find((player) => !player.isSelf).handCount, 1);
  assert.equal(bravoView.game.cards.some((card) => card.name === "Alpha One"), false);

  const hiddenCard = room.game.cards.find((card) => card.ownerId === "alpha" && card.zone === "library");
  hiddenCard.zone = "battlefield";
  hiddenCard.faceDown = true;
  hiddenCard.power = "2";
  hiddenCard.toughness = "2";
  hiddenCard.manaCost = "{1}{G}";
  hiddenCard.manaValue = 2;
  hiddenCard.colors = ["G"];
  hiddenCard.colorIdentity = ["G"];
  hiddenCard.keywords = ["Trample"];
  hiddenCard.oracleText = "Trample";
  const faceDownView = publicState(room, "bravo").game.cards.find((card) => card.gameId === hiddenCard.gameId);
  assert.equal(faceDownView.name, "Face-down card");
  assert.equal(faceDownView.imageUrl, "");
  assert.deepEqual(faceDownView.faces, []);
  assert.equal(faceDownView.scryfallId, "");
  assert.deepEqual(faceDownView.keywords, []);
  assert.equal(faceDownView.manaCost, "");
  assert.equal(faceDownView.oracleText, "");
  assert.equal(faceDownView.power, null);
  assert.equal(faceDownView.toughness, null);

  hiddenCard.faceDown = false;
  const exposedView = publicState(room, "bravo").game.cards.find((card) => card.gameId === hiddenCard.gameId);
  assert.equal(exposedView.scryfallId, hiddenCard.scryfallId);
  assert.equal(exposedView.manaCost, "{1}{G}");
  assert.deepEqual(exposedView.colors, ["G"]);
  assert.deepEqual(exposedView.keywords, ["Trample"]);
});

test("game actions update shared state and cannot modify another player's cards", () => {
  const room = createRoom();
  startReadyGame(room);

  applyAction(room, "alpha", { type: "draw", count: 1 });
  const handCard = room.game.cards.find((card) => card.ownerId === "alpha" && card.zone === "hand");
  applyAction(room, "alpha", { type: "move", gameId: handCard.gameId, zone: "stack" });
  assert.equal(handCard.zone, "stack");
  applyAction(room, "alpha", { type: "move", gameId: handCard.gameId, zone: "battlefield" });
  applyAction(room, "alpha", { type: "life", amount: -2 });

  assert.equal(handCard.zone, "battlefield");
  assert.equal(room.game.players.find((player) => player.userId === "alpha").life, 18);
  const opponentCard = room.game.cards.find((card) => card.ownerId === "bravo");
  const revision = room.revision;
  assert.throws(
    () => applyAction(room, "alpha", { type: "move", gameId: opponentCard.gameId, zone: "graveyard" }),
    /cannot be moved/
  );
  assert.equal(room.revision, revision);
});

test("spells use the shared stack, land cards play directly, and instants stay off the battlefield", () => {
  const room = createRoom();
  room.players.alpha.deck.cards[0].quantity = 3;
  startReadyGame(room);
  room.game.flow.started = true;
  room.game.flow.activePlayerId = "alpha";
  room.game.flow.priorityPlayerId = "alpha";
  room.game.flow.stepIndex = 3;

  applyAction(room, "alpha", { type: "draw", count: 1 });
  const creature = room.game.cards.find((card) => card.ownerId === "alpha" && card.zone === "hand");
  assert.throws(
    () => applyAction(room, "alpha", { type: "move", gameId: creature.gameId, zone: "combat" }),
    /Move cards from hand to the battlefield before combat/
  );
  applyAction(room, "alpha", { type: "move", gameId: creature.gameId, zone: "stack" });
  const creatureStackOrder = creature.stackOrder;
  assert.equal(room.game.flow.priorityPlayerId, "alpha");
  applyAction(room, "alpha", { type: "flow-pass-priority" });

  applyAction(room, "bravo", { type: "draw", count: 1 });
  const instant = room.game.cards.find((card) => card.ownerId === "bravo" && card.zone === "hand");
  instant.typeLine = "Instant";
  applyAction(room, "bravo", { type: "move", gameId: instant.gameId, zone: "stack" });
  assert.ok(instant.stackOrder > creatureStackOrder);
  assert.equal(room.game.flow.priorityPlayerId, "bravo");
  const publicStack = publicState(room, "bravo").game.cards
    .filter((card) => card.zone === "stack")
    .sort((first, second) => first.stackOrder - second.stackOrder);
  assert.deepEqual(publicStack.map((card) => card.gameId), [creature.gameId, instant.gameId]);
  assert.equal(publicState(room, "bravo").game.flow.priorityDurationMs, 30000);
  assert.equal(publicState(room, "bravo").game.flow.priorityKind, "stack");
  applyAction(room, "bravo", { type: "flow-pass-priority" });

  assert.throws(
    () => applyAction(room, "alpha", { type: "move", gameId: instant.gameId, zone: "battlefield" }),
    /Instants and sorceries cannot be moved/
  );
  assert.throws(
    () => applyAction(room, "alpha", { type: "move", gameId: instant.gameId, zone: "combat" }),
    /Instants and sorceries cannot be moved/
  );
  applyAction(room, "alpha", { type: "move", gameId: instant.gameId, zone: "graveyard" });
  assert.equal(instant.zone, "graveyard");

  applyAction(room, "alpha", { type: "move", gameId: creature.gameId, zone: "battlefield" });
  assert.equal(creature.zone, "battlefield");
  assert.equal(creature.controllerId, "alpha");

  applyAction(room, "alpha", { type: "draw", count: 1 });
  const land = room.game.cards.find((card) => card.ownerId === "alpha" && card.zone === "hand");
  land.typeLine = "Basic Land - Forest";
  assert.throws(
    () => applyAction(room, "alpha", { type: "move", gameId: land.gameId, zone: "stack" }),
    /Lands are played directly to the battlefield/
  );
  applyAction(room, "alpha", { type: "move", gameId: land.gameId, zone: "battlefield" });
  assert.equal(land.zone, "battlefield");
});

test("moving a commander from the command zone to the battlefield casts it onto the stack", () => {
  const room = createRoom();
  room.players.alpha.deck.cards[0].isCommander = true;
  startReadyGame(room);
  room.game.flow.started = true;
  room.game.flow.activePlayerId = "alpha";
  room.game.flow.priorityPlayerId = "alpha";
  room.game.flow.stepIndex = 3;

  const commander = room.game.cards.find((card) => card.ownerId === "alpha" && card.zone === "command");
  applyAction(room, "alpha", { type: "move", gameId: commander.gameId, zone: "battlefield" });

  assert.equal(commander.zone, "stack");
  assert.equal(room.game.flow.priorityKind, "stack");
  assert.equal(room.game.flow.priorityPlayerId, "alpha");
  applyAction(room, "alpha", { type: "flow-pass-priority" });
  applyAction(room, "bravo", { type: "flow-pass-priority" });

  assert.equal(commander.zone, "battlefield");
});

test("stack timeout auto-passes twice and resolves the top spell", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  room.game.flow.activePlayerId = "alpha";
  room.game.flow.priorityPlayerId = "alpha";
  room.game.flow.stepIndex = 3;

  applyAction(room, "alpha", { type: "draw", count: 1 });
  const spell = room.game.cards.find((card) => card.ownerId === "alpha" && card.zone === "hand");
  applyAction(room, "alpha", { type: "move", gameId: spell.gameId, zone: "stack" });
  assert.equal(room.game.flow.priorityPlayerId, "alpha");
  assert.equal(publicState(room, "alpha").game.flow.priorityDurationMs, 30000);

  const firstDeadline = room.game.flow.priorityDeadlineAt;
  assert.equal(expirePriorityWindow(room, firstDeadline), true);
  assert.equal(room.game.flow.priorityPlayerId, "bravo");
  assert.equal(room.game.flow.priorityKind, "stack");
  assert.equal(publicState(room, "bravo").game.flow.priorityDurationMs, 30000);
  assert.equal(room.game.flow.stackPassCount, 1);
  const secondDeadline = room.game.flow.priorityDeadlineAt;
  assert.equal(expirePriorityWindow(room, secondDeadline), true);

  assert.equal(spell.zone, "battlefield");
  assert.equal(room.game.flow.stackResolutionReadyId, null);
  assert.equal(room.game.flow.priorityPlayerId, "alpha");
  assert.equal(room.game.flow.priorityKind, "phase");
  assert.equal(room.game.flow.priorityDeadlineAt, null);
  assert.equal(publicState(room, "alpha").game.flow.priorityDurationMs, 5000);
  assert.equal(publicState(room, "alpha").game.flow.stackResolutionReadyId, null);
  assert.equal(expirePriorityWindow(room, Date.now() + 5000), false);
});

test("a priority holder's game action extends the stack window and they can hold priority", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  room.game.flow.activePlayerId = "alpha";
  room.game.flow.priorityPlayerId = "alpha";
  room.game.flow.stepIndex = 3;

  applyAction(room, "alpha", { type: "draw", count: 1 });
  const spell = room.game.cards.find((card) => card.ownerId === "alpha" && card.zone === "hand");
  applyAction(room, "alpha", { type: "move", gameId: spell.gameId, zone: "stack" });
  assert.equal(publicState(room, "alpha").game.flow.priorityDurationMs, 30000);
  assert.equal(publicState(room, "alpha").game.flow.priorityHeld, false);

  const permanent = room.game.cards.find((card) => card.ownerId === "alpha" && card !== spell);
  permanent.zone = "battlefield";
  applyAction(room, "alpha", { type: "tap", gameId: permanent.gameId, tapped: true });
  assert.equal(publicState(room, "alpha").game.flow.priorityDurationMs, 180000);
  assert.equal(publicState(room, "alpha").game.flow.priorityHeld, true);
  const autoExtendedDeadline = room.game.flow.priorityDeadlineAt;

  room.game.flow.priorityDeadlineAt -= 10000;
  const deadlineBeforeManualHold = room.game.flow.priorityDeadlineAt;
  applyAction(room, "alpha", { type: "flow-hold-priority" });
  assert.ok(room.game.flow.priorityDeadlineAt > deadlineBeforeManualHold);
  const heldDeadline = room.game.flow.priorityDeadlineAt;

  applyAction(room, "alpha", {
    type: "stack-target",
    gameId: spell.gameId,
    targetId: "player:bravo"
  });
  assert.equal(publicState(room, "alpha").game.flow.priorityDurationMs, 180000);
  assert.equal(publicState(room, "alpha").game.flow.priorityHeld, true);

  applyAction(room, "alpha", {
    type: "stack-target",
    gameId: spell.gameId,
    targetId: "player:alpha"
  });
  assert.equal(room.game.flow.priorityDeadlineAt, heldDeadline);
});

test("passing priority resolves each spell in order and prevents phase or turn progression", () => {
  const room = createRoom();
  room.players.alpha.deck.cards[0].quantity = 2;
  room.players.bravo.deck.cards[0].quantity = 2;
  startReadyGame(room);
  room.game.flow.started = true;
  room.game.flow.activePlayerId = "alpha";
  room.game.flow.priorityPlayerId = "alpha";
  room.game.flow.stepIndex = 0;

  applyAction(room, "alpha", { type: "draw", count: 1 });
  const creature = room.game.cards.find((card) => card.ownerId === "alpha" && card.zone === "hand");
  applyAction(room, "alpha", { type: "move", gameId: creature.gameId, zone: "stack" });

  applyAction(room, "alpha", { type: "flow-pass-priority" });
  applyAction(room, "bravo", { type: "draw", count: 1 });
  const instant = room.game.cards.find((card) => card.ownerId === "bravo" && card.zone === "hand");
  instant.typeLine = "Instant";
  applyAction(room, "bravo", { type: "move", gameId: instant.gameId, zone: "stack" });
  assert.equal(room.game.flow.priorityPlayerId, "bravo");

  assert.throws(() => applyAction(room, "alpha", { type: "flow-advance" }), /Resolve all spells/);
  assert.throws(() => applyAction(room, "alpha", { type: "flow-end-turn" }), /Resolve all spells/);

  applyAction(room, "bravo", { type: "flow-pass-priority" });
  applyAction(room, "alpha", { type: "flow-pass-priority" });
  assert.equal(instant.zone, "graveyard");
  assert.equal(creature.zone, "stack");
  assert.equal(room.game.flow.priorityPlayerId, "alpha");
  assert.equal(room.game.flow.priorityKind, "stack");

  applyAction(room, "alpha", { type: "flow-pass-priority" });
  applyAction(room, "bravo", { type: "flow-pass-priority" });
  assert.equal(creature.zone, "battlefield");
  assert.equal(room.game.flow.priorityKind, "phase");
  assert.equal(room.game.cards.some((card) => card.zone === "stack"), false);
});

test("creatures show summoning sickness until their controller's next turn", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  room.game.flow.activePlayerId = "alpha";
  room.game.flow.priorityPlayerId = "alpha";
  room.game.flow.stepIndex = 3;

  applyAction(room, "alpha", { type: "draw", count: 1 });
  const creature = room.game.cards.find((card) => card.ownerId === "alpha" && card.zone === "hand");
  applyAction(room, "alpha", { type: "move", gameId: creature.gameId, zone: "stack" });
  applyAction(room, "alpha", { type: "flow-pass-priority" });
  applyAction(room, "bravo", { type: "flow-pass-priority" });

  const publicCreature = publicState(room, "bravo").game.cards.find((card) => card.gameId === creature.gameId);
  assert.ok(creature.counters.some((counter) => counter.name === "Sick" && counter.kind === "keyword"));
  assert.ok(publicCreature.counters.some((counter) => counter.name === "Sick" && counter.kind === "keyword"));
  assert.equal(publicCreature.counters.find((counter) => counter.name === "Sick").count, undefined);

  applyAction(room, "alpha", {
    type: "counter",
    gameId: creature.gameId,
    name: "Sick",
    kind: "keyword",
    amount: -1
  });
  assert.equal(creature.counters.some((counter) => counter.name === "Sick"), false);
  applyAction(room, "alpha", {
    type: "counter",
    gameId: creature.gameId,
    name: "Sick",
    kind: "keyword",
    amount: 1
  });

  room.game.flow.stepIndex = 11;
  room.game.flow.priorityPlayerId = null;
  applyAction(room, "alpha", { type: "flow-end-turn" });
  assert.ok(creature.counters.some((counter) => counter.name === "Sick"));

  room.game.flow.stepIndex = 11;
  room.game.flow.priorityPlayerId = null;
  applyAction(room, "bravo", { type: "flow-end-turn" });
  assert.equal(creature.counters.some((counter) => counter.name === "Sick"), false);
});

test("battlefield positions are validated, synchronized, and retained in combat", () => {
  const room = createRoom();
  startReadyGame(room);
  applyAction(room, "alpha", { type: "draw", count: 1 });
  const card = room.game.cards.find((item) => item.ownerId === "alpha" && item.zone === "hand");
  const position = { x: 37.5, y: 62.25 };

  applyAction(room, "alpha", { type: "move", gameId: card.gameId, zone: "stack" });
  applyAction(room, "alpha", { type: "move", gameId: card.gameId, zone: "battlefield", position });

  assert.deepEqual(card.position, position);
  assert.deepEqual(
    publicState(room, "bravo").game.cards.find((item) => item.gameId === card.gameId).position,
    position
  );
  applyAction(room, "alpha", { type: "move", gameId: card.gameId, zone: "combat" });
  assert.deepEqual(card.position, position);
  assert.throws(
    () => applyAction(room, "alpha", { type: "move", gameId: card.gameId, zone: "battlefield", position: { x: 101, y: 10 } }),
    /Invalid battlefield position/
  );
});

test("zone changes reset card attributes while moving between play areas preserves them", () => {
  const room = createRoom();
  startReadyGame(room);
  const libraryCard = room.game.cards.find((item) => item.ownerId === "alpha" && item.zone === "library");
  assert.throws(
    () => applyAction(room, "alpha", { type: "tap", gameId: libraryCard.gameId, tapped: true }),
    /only be changed in play areas/
  );
  assert.throws(
    () => applyAction(room, "alpha", { type: "counter", gameId: libraryCard.gameId, name: "+1/+1", amount: 1 }),
    /only be changed in play areas/
  );
  applyAction(room, "alpha", { type: "draw", count: 1 });
  const card = room.game.cards.find((item) => item.ownerId === "alpha" && item.zone === "hand");
  applyAction(room, "alpha", { type: "move", gameId: card.gameId, zone: "stack" });
  applyAction(room, "alpha", { type: "move", gameId: card.gameId, zone: "battlefield" });
  card.tapped = true;
  card.faceDown = true;
  card.faceIndex = 1;
  card.counters = [{ name: "+1/+1", count: 2 }];

  applyAction(room, "alpha", { type: "move", gameId: card.gameId, zone: "combat" });
  assert.equal(card.tapped, true);
  assert.equal(card.counters[0].count, 2);

  applyAction(room, "alpha", { type: "move", gameId: card.gameId, zone: "graveyard" });
  assert.equal(card.tapped, false);
  assert.equal(card.faceDown, false);
  assert.equal(card.faceIndex, 0);
  assert.deepEqual(card.counters, []);
});

test("a card in hand can switch faces for inspection", () => {
  const room = createRoom();
  startReadyGame(room);
  applyAction(room, "alpha", { type: "draw", count: 1 });
  const card = room.game.cards.find((item) => item.ownerId === "alpha" && item.zone === "hand");
  card.faces = [{ name: "Front" }, { name: "Back" }];

  applyAction(room, "alpha", { type: "face", gameId: card.gameId, faceIndex: 1 });

  assert.equal(card.faceIndex, 1);
});

test("face-down cards can be set in hand and stay face-down when moved to exile", () => {
  const room = createRoom();
  startReadyGame(room);
  applyAction(room, "alpha", { type: "draw", count: 1 });
  const card = room.game.cards.find((item) => item.ownerId === "alpha" && item.zone === "hand");

  assert.throws(
    () => applyAction(room, "alpha", { type: "tap", gameId: card.gameId, tapped: true }),
    /only be changed in play areas/
  );
  applyAction(room, "alpha", { type: "face-down", gameId: card.gameId, faceDown: true });
  applyAction(room, "alpha", { type: "move", gameId: card.gameId, zone: "exile" });

  assert.equal(card.zone, "exile");
  assert.equal(card.faceDown, true);
  applyAction(room, "alpha", { type: "face-down", gameId: card.gameId, faceDown: false });
  assert.equal(card.faceDown, false);
});

test("remote rewind requests freeze actions and require opponent confirmation", () => {
  const room = createRoom();
  startGame(room);
  for (const userId of ["alpha", "bravo"]) {
    applyAction(room, userId, { type: "opening-hand" });
    applyAction(room, userId, { type: "keep-hand" });
  }

  const activePlayerId = room.game.flow.activePlayerId;
  const opponentId = activePlayerId === "alpha" ? "bravo" : "alpha";
  applyAction(room, activePlayerId, { type: "life", amount: 3 });
  applyAction(room, activePlayerId, { type: "life", amount: -1 });
  assert.equal(publicState(room, activePlayerId).game.undo.available, 2);

  requestUndo(room, activePlayerId, 2);
  const pendingUndo = publicState(room, opponentId).game.undo.pending;
  assert.equal(pendingUndo.actionCount, 2);
  assert.equal(pendingUndo.preview.players.find((player) => player.isSelf).life, 20);
  assert.equal(pendingUndo.preview.game.cards.some((card) => card.ownerId === activePlayerId && card.zone === "opponent-hand"), false);
  assert.throws(() => applyAction(room, activePlayerId, { type: "life", amount: 1 }), /rewind request is pending/);
  assert.throws(() => respondToUndo(room, activePlayerId, true), /Only the opponent/);
  respondToUndo(room, opponentId, true);

  assert.equal(room.game.players.find((player) => player.userId === activePlayerId).life, 20);
  assert.equal(room.pendingUndo, null);
  assert.equal(publicState(room, activePlayerId).game.undo.available, 0);
});

test("rewind keeps five meaningful checkpoints and ignores routine priority passes", () => {
  const room = createRoom();
  startGame(room);
  for (const userId of ["alpha", "bravo"]) {
    applyAction(room, userId, { type: "opening-hand" });
    applyAction(room, userId, { type: "keep-hand" });
  }

  const activePlayerId = room.game.flow.activePlayerId;
  applyAction(room, activePlayerId, { type: "flow-advance" });
  applyAction(room, activePlayerId, { type: "flow-pass-priority" });
  applyAction(room, room.game.flow.priorityPlayerId, { type: "flow-pass-priority" });
  assert.equal(publicState(room, activePlayerId).game.undo.available, 1);

  for (let index = 0; index < 7; index += 1) {
    applyAction(room, activePlayerId, { type: "life", amount: 1 });
  }

  assert.equal(publicState(room, activePlayerId).game.undo.available, 5);
  assert.equal(getUndoPreview(room, activePlayerId, 5).players
    .find((player) => player.isSelf).life, 22);
});

test("persisted game snapshots restore private state, history, and remaining priority time", () => {
  const room = createRoom();
  startGame(room);
  for (const userId of ["alpha", "bravo"]) {
    applyAction(room, userId, { type: "opening-hand" });
    applyAction(room, userId, { type: "keep-hand" });
  }

  const activePlayerId = room.game.flow.activePlayerId;
  applyAction(room, activePlayerId, { type: "flow-advance" });
  applyAction(room, activePlayerId, { type: "flow-pass-priority" });
  const stored = persistedRoomData(room);
  const restored = restorePersistedRoom(stored);

  assert.equal(stored.players.alpha.socketId, undefined);
  assert.deepEqual(restored.game.cards, room.game.cards);
  assert.deepEqual(restored.game.players.map((player) => player.library),
    room.game.players.map((player) => player.library));
  assert.equal(restored.game.flow.priorityPlayerId, room.game.flow.priorityPlayerId);
  assert.ok(restored.game.flow.priorityDeadlineAt >= Date.now());
  assert.equal(restored.gameHistory.length, room.gameHistory.length);
  assert.equal(restored.players.alpha.deck.name, room.players.alpha.deck.name);
});

test("remote rewind previews show the selected historical board without revealing opponent hands", () => {
  const room = createRoom();
  startGame(room);
  for (const userId of ["alpha", "bravo"]) {
    applyAction(room, userId, { type: "opening-hand" });
    applyAction(room, userId, { type: "keep-hand" });
  }

  const activePlayerId = room.game.flow.activePlayerId;
  const opponentId = activePlayerId === "alpha" ? "bravo" : "alpha";
  applyAction(room, activePlayerId, { type: "life", amount: 3 });
  applyAction(room, activePlayerId, { type: "life", amount: -1 });

  const preview = getUndoPreview(room, activePlayerId, 1);
  assert.equal(preview.revision, room.revision);
  assert.equal(preview.players.find((player) => player.isSelf).life, 23);
  assert.equal(preview.game.cards.some((card) => card.ownerId === opponentId && card.zone === "opponent-hand"), false);
  assert.throws(() => getUndoPreview(room, opponentId, 1), /Only the active player/);
});

test("rejecting a rewind request leaves the game unchanged", () => {
  const room = createRoom();
  startGame(room);
  for (const userId of ["alpha", "bravo"]) {
    applyAction(room, userId, { type: "opening-hand" });
    applyAction(room, userId, { type: "keep-hand" });
  }
  const activePlayerId = room.game.flow.activePlayerId;
  const opponentId = activePlayerId === "alpha" ? "bravo" : "alpha";
  applyAction(room, activePlayerId, { type: "life", amount: 2 });

  requestUndo(room, activePlayerId, 1);
  respondToUndo(room, opponentId, false);

  assert.equal(room.game.players.find((player) => player.userId === activePlayerId).life, 22);
  assert.equal(room.pendingUndo, null);
});

test("opening hands redraw fewer cards after a mulligan and stop after keeping", () => {
  const room = createRoom();
  room.players.alpha.deck.cards[0].quantity = 10;
  startGame(room);

  const alpha = room.game.players.find((player) => player.userId === "alpha");
  applyAction(room, "alpha", { type: "opening-hand" });
  assert.equal(room.game.cards.filter((card) => card.ownerId === "alpha" && card.zone === "hand").length, 7);
  assert.equal(alpha.openingHandDrawn, true);

  applyAction(room, "alpha", { type: "opening-hand" });
  assert.equal(room.game.cards.filter((card) => card.ownerId === "alpha" && card.zone === "hand").length, 6);
  assert.equal(alpha.mulliganCount, 1);
  assert.equal(publicState(room, "alpha").players.find((player) => player.isSelf).mulliganCount, 1);
  assert.equal(publicState(room, "bravo").players.find((player) => !player.isSelf).mulliganCount, null);

  applyAction(room, "alpha", { type: "keep-hand" });
  assert.equal(alpha.openingHandKept, true);
  assert.throws(() => applyAction(room, "alpha", { type: "opening-hand" }), /already kept/);
  assert.throws(() => applyAction(room, "alpha", { type: "keep-hand" }), /before keeping/);
});

test("a player cannot take game actions until they keep their opening hand", () => {
  const room = createRoom();
  room.players.alpha.deck.cards[0].quantity = 10;
  startGame(room);

  applyAction(room, "alpha", { type: "opening-hand" });
  assert.throws(
    () => applyAction(room, "alpha", { type: "draw", count: 1 }),
    /Keep your opening hand/
  );
  assert.throws(() => peekLibrary(room, "alpha", "scry"), /Keep your opening hand/);

  applyAction(room, "alpha", { type: "keep-hand" });
  applyAction(room, "alpha", { type: "draw", count: 1 });
  assert.equal(room.game.cards.filter((card) => card.ownerId === "alpha" && card.zone === "hand").length, 8);
});

test("scry and surveil inspect multiple top cards and resolve each choice", () => {
  const room = createRoom();
  startReadyGame(room);

  const alpha = room.game.players.find((player) => player.userId === "alpha");
  const bravo = room.game.players.find((player) => player.userId === "bravo");
  const alphaTopCards = alpha.library.slice(-2).reverse();
  const bravoTop = bravo.library.at(-1);
  const peekedCards = peekLibrary(room, "alpha", "scry", 2);

  assert.deepEqual(peekedCards.map((card) => card.gameId), alphaTopCards);
  assert.equal(publicState(room, "bravo").game.cards.some((card) => alphaTopCards.includes(card.gameId)), false);
  assert.throws(() => peekLibrary(room, "alpha", "mill", 2), /Invalid library action/);
  assert.throws(() => peekLibrary(room, "alpha", "scry", 3), /valid number/);
  assert.throws(
    () => applyAction(room, "alpha", {
      type: "library-look",
      method: "scry",
      cards: [{ gameId: bravoTop, destination: "top" }, { gameId: alphaTopCards[1], destination: "top" }]
    }),
    /no longer on top/
  );

  applyAction(room, "alpha", {
    type: "library-look",
    method: "scry",
    cards: [
      { gameId: alphaTopCards[0], destination: "bottom" },
      { gameId: alphaTopCards[1], destination: "top" }
    ]
  });
  assert.deepEqual(alpha.library, alphaTopCards);

  const surveilTopCards = alpha.library.slice(-2).reverse();
  applyAction(room, "alpha", {
    type: "library-look",
    method: "surveil",
    cards: [
      { gameId: surveilTopCards[0], destination: "graveyard" },
      { gameId: surveilTopCards[1], destination: "top" }
    ]
  });
  assert.equal(alpha.library.includes(surveilTopCards[0]), false);
  assert.equal(room.game.cards.find((card) => card.gameId === surveilTopCards[0]).zone, "graveyard");
  assert.equal(alpha.library.at(-1), surveilTopCards[1]);
  assert.throws(
    () => applyAction(room, "alpha", {
      type: "library-look",
      method: "surveil",
      cards: [{ gameId: surveilTopCards[0], destination: "graveyard" }]
    }),
    /no longer on top/
  );
});

test("library search reveals only the player's cards and moves selected cards atomically", () => {
  const room = createRoom();
  room.players.alpha.deck.cards[0].quantity = 4;
  startReadyGame(room);

  const alpha = room.game.players.find((player) => player.userId === "alpha");
  const bravo = room.game.players.find((player) => player.userId === "bravo");
  const alphaCards = searchLibrary(room, "alpha");
  const bravoCards = searchLibrary(room, "bravo");
  assert.equal(alphaCards.length, alpha.library.length);
  assert.equal(alphaCards.some((card) => bravoCards.some((other) => other.gameId === card.gameId)), false);

  const [toHand, toGraveyard] = alphaCards;
  assert.throws(() => applyAction(room, "alpha", {
    type: "library-search",
    cards: [
      { gameId: toHand.gameId, zone: "hand" },
      { gameId: "not-in-library", zone: "graveyard" }
    ]
  }), /valid destination/);
  assert.throws(() => applyAction(room, "alpha", {
    type: "library-search",
    cards: [{ gameId: bravoCards[0].gameId, zone: "hand" }]
  }), /valid destination/);
  assert.equal(alpha.library.includes(toHand.gameId), true);

  const remainingLibrary = alpha.library.filter((gameId) =>
    gameId !== toHand.gameId && gameId !== toGraveyard.gameId
  );
  const originalRandom = Math.random;
  Math.random = () => 0;
  try {
    applyAction(room, "alpha", {
      type: "library-search",
      cards: [
        { gameId: toHand.gameId, zone: "hand" },
        { gameId: toGraveyard.gameId, zone: "graveyard" }
      ]
    });
  } finally {
    Math.random = originalRandom;
  }
  assert.equal(room.game.cards.find((card) => card.gameId === toHand.gameId).zone, "hand");
  assert.equal(room.game.cards.find((card) => card.gameId === toGraveyard.gameId).zone, "graveyard");
  assert.equal(alpha.library.includes(toHand.gameId), false);
  assert.equal(alpha.library.includes(toGraveyard.gameId), false);
  assert.deepEqual([...alpha.library].sort(), [...remainingLibrary].sort());
});

test("a player can control their own card on the opponent battlefield and attach it to an opponent permanent", () => {
  const room = createRoom();
  startReadyGame(room);

  applyAction(room, "alpha", { type: "draw", count: 1 });
  const alphaCard = room.game.cards.find((card) => card.ownerId === "alpha" && card.zone === "hand");
  applyAction(room, "alpha", { type: "move", gameId: alphaCard.gameId, zone: "stack" });
  applyAction(room, "alpha", { type: "move", gameId: alphaCard.gameId, zone: "opponent-battlefield" });

  assert.equal(alphaCard.zone, "battlefield");
  assert.equal(alphaCard.controllerId, "bravo");
  assert.equal(
    publicState(room, "alpha").game.cards.find((card) => card.gameId === alphaCard.gameId).zone,
    "opponent-battlefield"
  );
  assert.equal(
    publicState(room, "bravo").game.cards.find((card) => card.gameId === alphaCard.gameId).zone,
    "battlefield"
  );

  applyAction(room, "bravo", { type: "draw", count: 1 });
  const bravoPermanent = room.game.cards.find((card) => card.ownerId === "bravo" && card.zone === "hand");
  applyAction(room, "bravo", { type: "move", gameId: bravoPermanent.gameId, zone: "stack" });
  applyAction(room, "bravo", { type: "move", gameId: bravoPermanent.gameId, zone: "battlefield" });
  applyAction(room, "alpha", { type: "group", firstId: alphaCard.gameId, secondId: bravoPermanent.gameId });

  assert.equal(alphaCard.controllerId, "bravo");
  assert.ok(alphaCard.groupId);
  assert.equal(alphaCard.groupId, bravoPermanent.groupId);

  applyAction(room, "alpha", { type: "move", gameId: alphaCard.gameId, zone: "graveyard" });
  assert.equal(alphaCard.zone, "graveyard");
  assert.equal(alphaCard.groupId, null);
  assert.equal(bravoPermanent.zone, "battlefield");
  assert.equal(bravoPermanent.groupId, null);
});

test("a player cannot attach a card to an opponent card outside the battlefield", () => {
  const room = createRoom();
  startReadyGame(room);

  const alphaCard = room.game.cards.find((card) => card.ownerId === "alpha");
  const bravoCard = room.game.cards.find((card) => card.ownerId === "bravo");
  alphaCard.zone = "battlefield";
  bravoCard.zone = "hand";

  assert.throws(
    () => applyAction(room, "alpha", { type: "group", firstId: alphaCard.gameId, secondId: bravoCard.gameId }),
    /cannot be grouped/
  );
});

test("cards can only be grouped on the battlefield and split when moved elsewhere", () => {
  const room = createRoom();
  startReadyGame(room);
  const [first, second] = room.game.cards.filter((card) => card.ownerId === "alpha");
  first.zone = "battlefield";
  second.zone = "battlefield";

  applyAction(room, "alpha", { type: "group", firstId: first.gameId, secondId: second.gameId });
  assert.ok(first.groupId);
  assert.equal(first.groupId, second.groupId);

  applyAction(room, "alpha", { type: "move", gameId: second.gameId, zone: "combat" });
  assert.equal(first.zone, "combat");
  assert.equal(second.zone, "combat");
  assert.equal(first.groupId, null);
  assert.equal(second.groupId, null);

  assert.throws(
    () => applyAction(room, "alpha", { type: "group", firstId: first.gameId, secondId: second.gameId }),
    /cannot be grouped/
  );
});

test("priority passes from the active player to the opponent before advancing the step", () => {
  const room = createRoom();
  startGame(room);

  for (const userId of ["alpha", "bravo"]) {
    applyAction(room, userId, { type: "opening-hand" });
    applyAction(room, userId, { type: "keep-hand" });
    if (userId === "alpha") {
      assert.equal(room.game.flow.started, false);
      assert.throws(
        () => applyAction(room, room.game.flow.activePlayerId, { type: "flow-end-turn" }),
        /Both players must keep/
      );
    }
  }

  const firstPlayerId = room.game.flow.activePlayerId;
  const secondPlayerId = firstPlayerId === "alpha" ? "bravo" : "alpha";
  assert.equal(room.game.flow.started, true);
  assert.equal(publicState(room, "alpha").game.flow.step, "Untap step");
  assert.equal(room.game.flow.priorityPlayerId, null);
  assert.throws(() => applyAction(room, secondPlayerId, { type: "flow-advance" }), /Only the active player/);

  applyAction(room, firstPlayerId, { type: "flow-advance" });
  assert.equal(publicState(room, "bravo").game.flow.step, "Upkeep");
  assert.equal(room.game.flow.priorityPlayerId, firstPlayerId);
  assert.throws(() => applyAction(room, firstPlayerId, { type: "flow-advance" }), /Pass priority/);
  assert.throws(
    () => applyAction(room, secondPlayerId, { type: "flow-pass-priority" }),
    /do not have priority/
  );

  applyAction(room, firstPlayerId, { type: "flow-pass-priority" });
  assert.equal(room.game.flow.priorityPlayerId, secondPlayerId);
  assert.ok(room.game.flow.priorityDeadlineAt > Date.now());
  assert.equal(publicState(room, "alpha").game.flow.priorityDurationMs, 5000);
  assert.equal(publicState(room, "alpha").game.flow.priorityKind, "phase");
  applyAction(room, secondPlayerId, { type: "flow-pass-priority" });
  assert.equal(publicState(room, "alpha").game.flow.step, "Draw step");
  assert.equal(room.game.flow.priorityPlayerId, firstPlayerId);
  assert.equal(room.game.flow.turnNumber, 1);
});

test("only the priority holder can act and their actions refresh the auto-pass timer", () => {
  const room = createRoom();
  startGame(room);
  for (const userId of ["alpha", "bravo"]) {
    applyAction(room, userId, { type: "opening-hand" });
    applyAction(room, userId, { type: "keep-hand" });
  }

  const activePlayerId = room.game.flow.activePlayerId;
  const opponentId = activePlayerId === "alpha" ? "bravo" : "alpha";
  applyAction(room, activePlayerId, { type: "flow-advance" });
  applyAction(room, activePlayerId, { type: "flow-pass-priority" });
  assert.ok(room.game.flow.priorityDeadlineAt);
  const originalDeadline = room.game.flow.priorityDeadlineAt;
  assert.throws(
    () => applyAction(room, activePlayerId, { type: "life", amount: 1 }),
    /do not control the game/
  );
  applyAction(room, opponentId, { type: "life", amount: 1 });
  assert.equal(room.game.flow.priorityPlayerId, opponentId);
  const refreshedDeadline = room.game.flow.priorityDeadlineAt;
  assert.ok(refreshedDeadline >= originalDeadline);
  assert.equal(expirePriorityWindow(room, refreshedDeadline - 1), false);
  assert.equal(room.game.players.find((player) => player.userId === opponentId).life, 21);
  applyAction(room, opponentId, { type: "flow-pass-priority" });
  assert.equal(publicState(room, activePlayerId).game.flow.step, "Draw step");
});

test("combat blocking, damage assignment, custom stat counters, and end-turn cleanup sync", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  const activePlayerId = room.game.flow.activePlayerId;
  const defenderId = activePlayerId === "alpha" ? "bravo" : "alpha";
  const attackers = room.game.cards.filter((card) => card.ownerId === activePlayerId).slice(0, 2);
  const blockers = room.game.cards.filter((card) => card.ownerId === defenderId).slice(0, 2);
  const [attacker, secondAttacker] = attackers;
  const [firstBlocker, secondBlocker] = blockers;

  for (const card of attackers) {
    card.zone = "combat";
    card.controllerId = activePlayerId;
    card.typeLine = "Creature";
    card.power = "3";
    card.toughness = "1";
  }
  for (const card of blockers) {
    card.zone = "combat";
    card.controllerId = defenderId;
    card.typeLine = "Creature";
    card.power = "2";
    card.toughness = "2";
  }

  applyAction(room, activePlayerId, { type: "counter", gameId: attacker.gameId, name: "+1/+1", amount: 1 });
  applyAction(room, activePlayerId, { type: "counter", gameId: attacker.gameId, name: "+1/+1", amount: 1 });
  applyAction(room, activePlayerId, { type: "counter", gameId: attacker.gameId, name: "+2/+1", kind: "custom", amount: 1 });
  applyAction(room, activePlayerId, { type: "counter", gameId: attacker.gameId, name: "+1/+2", kind: "custom", amount: 1 });
  applyAction(room, activePlayerId, { type: "counter", gameId: attacker.gameId, name: "+5/+5", kind: "keyword", amount: 1 });
  applyAction(room, activePlayerId, {
    type: "combat-target",
    gameId: attacker.gameId,
    targetId: `player:${defenderId}`
  });
  room.game.flow.priorityPlayerId = defenderId;
  applyAction(room, defenderId, { type: "combat-block", gameId: firstBlocker.gameId, attackerId: attacker.gameId });
  applyAction(room, defenderId, { type: "combat-block", gameId: secondBlocker.gameId, attackerId: attacker.gameId });
  assert.throws(
    () => applyAction(room, defenderId, { type: "combat-block", gameId: firstBlocker.gameId, attackerId: secondAttacker.gameId }),
    /only one attacker/
  );
  room.game.flow.priorityPlayerId = activePlayerId;

  const playersBefore = room.game.players.map((player) => player.life);
  const defenderLifeBefore = room.game.players.find((player) => player.userId === defenderId).life;
  assert.throws(() => applyAction(room, activePlayerId, {
    type: "combat-damage",
    gameId: attacker.gameId,
    targetAmount: 1,
    blockers: [
      { gameId: firstBlocker.gameId, amount: 4 },
      { gameId: secondBlocker.gameId, amount: 4 }
    ]
  }), /exceed the creature's current power/);

  applyAction(room, activePlayerId, {
    type: "combat-damage",
    gameId: attacker.gameId,
    targetAmount: 2,
    blockers: [
      { gameId: firstBlocker.gameId, amount: 3 },
      { gameId: secondBlocker.gameId, amount: 3 }
    ]
  });
  assert.equal(firstBlocker.markedDamage, 3);
  assert.equal(secondBlocker.markedDamage, 3);
  assert.equal(attacker.markedDamage, 4);
  assert.equal(attacker.damageAssignment, null);
  assert.equal(attacker.zone, "battlefield");
  assert.equal(firstBlocker.zone, "battlefield");
  assert.equal(secondBlocker.zone, "battlefield");
  assert.equal(room.game.players.find((player) => player.userId === defenderId).life, defenderLifeBefore - 2);
  assert.equal(secondAttacker.zone, "combat");
  assert.deepEqual(room.game.players.map((player) => player.life), playersBefore.map((lifeTotal, index) =>
    room.game.players[index].userId === defenderId ? lifeTotal - 2 : lifeTotal
  ));
  const publicAttacker = publicState(room, defenderId).game.cards.find((card) => card.gameId === attacker.gameId);
  assert.equal(publicAttacker.damageAssignment, null);
  assert.equal(publicAttacker.markedDamage, 4);

  applyAction(room, activePlayerId, {
    type: "combat-target",
    gameId: secondAttacker.gameId,
    targetId: `player:${defenderId}`
  });
  applyAction(room, activePlayerId, {
    type: "combat-damage",
    gameId: secondAttacker.gameId,
    targetAmount: 3,
    blockers: []
  });
  assert.equal(secondAttacker.damageAssignment, null);
  assert.equal(secondAttacker.zone, "battlefield");

  applyAction(room, activePlayerId, { type: "poison", playerId: defenderId, amount: 1 });
  assert.equal(publicState(room, activePlayerId).players.find((player) => player.id === defenderId).poison, 1);
  room.game.flow.priorityPlayerId = defenderId;
  for (const name of ["Loyalty", "Lore", "Stun", "Charge"]) {
    applyAction(room, defenderId, { type: "counter", gameId: firstBlocker.gameId, name, amount: 1 });
  }
  applyAction(room, defenderId, { type: "counter", gameId: firstBlocker.gameId, name: "Flying", kind: "keyword", amount: 1 });
  assert.equal(firstBlocker.counters.length, 5);
  assert.equal(firstBlocker.counters.find((counter) => counter.kind === "keyword").name, "Flying");
  assert.throws(() => applyAction(room, defenderId, { type: "counter", gameId: firstBlocker.gameId, name: "", kind: "custom", amount: 1 }), /Invalid counter change/);
  assert.throws(() => applyAction(room, defenderId, { type: "counter", gameId: firstBlocker.gameId, name: "x".repeat(65), kind: "custom", amount: 1 }), /Invalid counter change/);

  room.game.flow.stepIndex = 7;
  room.game.flow.priorityPlayerId = activePlayerId;
  applyAction(room, activePlayerId, { type: "flow-end-turn" });
  assert.equal(firstBlocker.markedDamage, 0);
  assert.equal(secondBlocker.markedDamage, 0);
  assert.equal(attacker.attackTargetId, null);
  assert.equal(firstBlocker.blockedAttackerId, null);
  assert.equal(attacker.damageAssignment, null);
  assert.equal(secondAttacker.damageAssignment, null);
});

test("combat damage reduces planeswalker loyalty and removes only that combat group", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  const activePlayerId = room.game.flow.activePlayerId;
  const defenderId = activePlayerId === "alpha" ? "bravo" : "alpha";
  const attacker = room.game.cards.find((card) => card.ownerId === activePlayerId);
  const remainingAttacker = room.game.cards.find((card) => card.ownerId === activePlayerId && card !== attacker);
  const blocker = room.game.cards.find((card) => card.ownerId === defenderId);
  const planeswalker = room.game.cards.find((card) => card.ownerId === defenderId && card !== blocker);

  Object.assign(attacker, { zone: "combat", controllerId: activePlayerId, typeLine: "Creature", power: "5", toughness: "5" });
  Object.assign(remainingAttacker, { zone: "combat", controllerId: activePlayerId, typeLine: "Creature", power: "4", toughness: "4" });
  Object.assign(blocker, { zone: "combat", controllerId: defenderId, typeLine: "Creature", power: "2", toughness: "2" });
  Object.assign(planeswalker, { zone: "battlefield", controllerId: defenderId, typeLine: "Planeswalker", loyalty: "5", counters: [] });

  applyAction(room, activePlayerId, { type: "combat-target", gameId: attacker.gameId, targetId: planeswalker.gameId });
  room.game.flow.priorityPlayerId = defenderId;
  applyAction(room, defenderId, { type: "combat-block", gameId: blocker.gameId, attackerId: attacker.gameId });
  room.game.flow.priorityPlayerId = activePlayerId;
  applyAction(room, activePlayerId, {
    type: "combat-damage",
    gameId: attacker.gameId,
    targetAmount: 2,
    blockers: [{ gameId: blocker.gameId, amount: 3 }]
  });

  assert.equal(planeswalker.counters.find((counter) => counter.name === "Loyalty").count, 3);
  assert.equal(attacker.zone, "battlefield");
  assert.equal(blocker.zone, "battlefield");
  assert.equal(attacker.markedDamage, 2);
  assert.equal(blocker.markedDamage, 3);
  assert.equal(remainingAttacker.zone, "combat");
  assert.notEqual(attacker.zone, "graveyard");
  assert.notEqual(blocker.zone, "graveyard");
});

test("combat damage reduces Battle defense counters without moving the Battle", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  const activePlayerId = room.game.flow.activePlayerId;
  const defenderId = activePlayerId === "alpha" ? "bravo" : "alpha";
  const attacker = room.game.cards.find((card) => card.ownerId === activePlayerId);
  const remainingAttacker = room.game.cards.find((card) => card.ownerId === activePlayerId && card !== attacker);
  const blocker = room.game.cards.find((card) => card.ownerId === defenderId);
  const battle = {
    gameId: "battle-under-test",
    ownerId: activePlayerId,
    controllerId: activePlayerId,
    zone: "battlefield",
    typeLine: "Battle — Siege",
    defense: "5",
    defenderId,
    counters: [{ name: "Defense", kind: "standard", count: 5 }],
    markedDamage: 0,
    faceDown: false
  };
  room.game.cards.push(battle);

  Object.assign(attacker, { zone: "combat", controllerId: activePlayerId, typeLine: "Creature", power: "5", toughness: "5" });
  Object.assign(remainingAttacker, { zone: "combat", controllerId: activePlayerId, typeLine: "Creature", power: "4", toughness: "4" });
  Object.assign(blocker, { zone: "combat", controllerId: defenderId, typeLine: "Creature", power: "2", toughness: "2" });
  room.game.flow.priorityPlayerId = activePlayerId;
  applyAction(room, activePlayerId, { type: "combat-target", gameId: attacker.gameId, targetId: battle.gameId });
  room.game.flow.priorityPlayerId = defenderId;
  applyAction(room, defenderId, { type: "combat-block", gameId: blocker.gameId, attackerId: attacker.gameId });
  room.game.flow.priorityPlayerId = activePlayerId;
  applyAction(room, activePlayerId, {
    type: "combat-damage",
    gameId: attacker.gameId,
    targetAmount: 2,
    blockers: [{ gameId: blocker.gameId, amount: 3 }]
  });

  assert.equal(battle.counters.find((counter) => counter.name === "Defense").count, 3);
  assert.equal(battle.zone, "battlefield");
  assert.equal(attacker.zone, "battlefield");
  assert.equal(blocker.zone, "battlefield");
  assert.equal(remainingAttacker.zone, "combat");

  applyAction(room, activePlayerId, {
    type: "combat-target",
    gameId: remainingAttacker.gameId,
    targetId: battle.gameId
  });
  applyAction(room, activePlayerId, {
    type: "combat-damage",
    gameId: remainingAttacker.gameId,
    targetAmount: 3,
    blockers: []
  });
  assert.equal(battle.counters.find((counter) => counter.name === "Defense").count, 0);
  assert.equal(battle.zone, "battlefield");
  assert.equal(remainingAttacker.zone, "battlefield");
});

test("casting a Battle requires and preserves its selected defender", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  const activePlayerId = room.game.flow.activePlayerId;
  const defenderId = activePlayerId === "alpha" ? "bravo" : "alpha";
  const battle = room.game.cards.find((card) => card.ownerId === activePlayerId);
  battle.zone = "hand";
  battle.typeLine = "Battle — Siege";
  battle.defense = "5";
  room.game.players.find((player) => player.userId === activePlayerId).library =
    room.game.players.find((player) => player.userId === activePlayerId).library.filter((gameId) => gameId !== battle.gameId);

  room.game.flow.priorityPlayerId = activePlayerId;
  assert.throws(() => applyAction(room, activePlayerId, {
    type: "move",
    gameId: battle.gameId,
    zone: "stack"
  }), /Choose a defender/);
  applyAction(room, activePlayerId, {
    type: "battle-defender",
    gameId: battle.gameId,
    defenderId
  });
  applyAction(room, activePlayerId, { type: "move", gameId: battle.gameId, zone: "stack" });
  assert.equal(battle.defenderId, defenderId);

  applyAction(room, activePlayerId, { type: "flow-pass-priority" });
  applyAction(room, defenderId, { type: "flow-pass-priority" });
  assert.equal(battle.zone, "battlefield");
  assert.equal(battle.defenderId, defenderId);
  assert.equal(battle.counters.find((counter) => counter.name === "Defense").count, 5);
});

test("deathtouch attackers can assign one damage to each blocker", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  const activePlayerId = room.game.flow.activePlayerId;
  const defenderId = activePlayerId === "alpha" ? "bravo" : "alpha";
  const attacker = room.game.cards.find((card) => card.ownerId === activePlayerId);
  const blockers = room.game.cards.filter((card) => card.ownerId === defenderId).slice(0, 2);

  attacker.zone = "combat";
  attacker.controllerId = activePlayerId;
  attacker.typeLine = "Creature";
  attacker.power = "3";
  attacker.toughness = "3";
  for (const blocker of blockers) {
    blocker.zone = "combat";
    blocker.controllerId = defenderId;
    blocker.typeLine = "Creature";
    blocker.power = "2";
    blocker.toughness = "2";
  }

  applyAction(room, activePlayerId, {
    type: "combat-target",
    gameId: attacker.gameId,
    targetId: `player:${defenderId}`
  });
  room.game.flow.priorityPlayerId = defenderId;
  for (const blocker of blockers) {
    applyAction(room, defenderId, {
      type: "combat-block",
      gameId: blocker.gameId,
      attackerId: attacker.gameId
    });
  }
  room.game.flow.priorityPlayerId = activePlayerId;
  applyAction(room, activePlayerId, {
    type: "counter",
    gameId: attacker.gameId,
    name: "Deathtouch",
    kind: "keyword",
    amount: 1
  });

  applyAction(room, activePlayerId, {
    type: "combat-damage",
    gameId: attacker.gameId,
    targetAmount: 0,
    blockers: blockers.map((blocker) => ({ gameId: blocker.gameId, amount: 1 }))
  });

  assert.equal(blockers[0].markedDamage, 1);
  assert.equal(blockers[1].markedDamage, 1);
});

test("a spell on the stack can target either player or a face-up permanent", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  const activePlayerId = room.game.flow.activePlayerId;
  room.game.flow.priorityPlayerId = activePlayerId;
  const stackCard = room.game.cards.find((card) => card.ownerId === activePlayerId);
  const permanent = room.game.cards.find((card) => card !== stackCard);
  const faceDownCard = room.game.cards.find((card) => card !== stackCard && card !== permanent);
  const handCard = room.game.cards.find((card) => card !== stackCard && card !== permanent && card !== faceDownCard);
  stackCard.zone = "stack";
  permanent.zone = "battlefield";
  permanent.typeLine = "Creature";
  faceDownCard.zone = "battlefield";
  faceDownCard.typeLine = "Creature";
  faceDownCard.faceDown = true;
  handCard.zone = "hand";
  handCard.typeLine = "Creature";

  applyAction(room, activePlayerId, {
    type: "stack-target",
    gameId: stackCard.gameId,
    targetId: `player:${activePlayerId}`
  });
  assert.equal(stackCard.stackTargetId, `player:${activePlayerId}`);
  const opponentId = activePlayerId === "alpha" ? "bravo" : "alpha";
  applyAction(room, activePlayerId, {
    type: "stack-target",
    gameId: stackCard.gameId,
    targetId: `player:${opponentId}`
  });
  assert.equal(stackCard.stackTargetId, `player:${opponentId}`);
  applyAction(room, activePlayerId, {
    type: "stack-target",
    gameId: stackCard.gameId,
    targetId: permanent.gameId
  });
  assert.equal(stackCard.stackTargetId, permanent.gameId);
  assert.equal(publicState(room, activePlayerId).game.cards.find((card) => card.gameId === stackCard.gameId).stackTargetId, permanent.gameId);
  assert.throws(() => applyAction(room, activePlayerId, {
    type: "stack-target",
    gameId: stackCard.gameId,
    targetId: faceDownCard.gameId
  }), /face-up permanent/);
  assert.throws(() => applyAction(room, activePlayerId, {
    type: "stack-target",
    gameId: stackCard.gameId,
    targetId: handCard.gameId
  }), /face-up permanent/);

  applyAction(room, activePlayerId, { type: "stack-target", gameId: stackCard.gameId, targetId: "" });
  assert.equal(stackCard.stackTargetId, null);
});

test("enchantments can resolve without a target", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  room.game.flow.activePlayerId = "alpha";
  room.game.flow.priorityPlayerId = "alpha";
  const enchantment = room.game.cards.find((card) => card.ownerId === "alpha");
  enchantment.typeLine = "Enchantment";
  applyAction(room, "alpha", { type: "move", gameId: enchantment.gameId, zone: "stack" });

  applyAction(room, "alpha", { type: "stack-target", gameId: enchantment.gameId, targetId: "" });
  assert.equal(expirePriorityWindow(room, room.game.flow.priorityDeadlineAt), true);
  assert.equal(expirePriorityWindow(room, room.game.flow.priorityDeadlineAt), true);
  assert.equal(enchantment.zone, "battlefield");
  assert.equal(enchantment.stackTargetId, null);
});

test("an enchantment keeps its chosen target after resolving", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  room.game.flow.activePlayerId = "alpha";
  room.game.flow.priorityPlayerId = "alpha";
  const enchantment = room.game.cards.find((card) => card.ownerId === "alpha");
  const permanent = room.game.cards.find((card) => card.ownerId === "bravo");
  enchantment.typeLine = "Enchantment - Aura";
  permanent.typeLine = "Creature";
  permanent.zone = "battlefield";
  applyAction(room, "alpha", { type: "move", gameId: enchantment.gameId, zone: "stack" });
  applyAction(room, "alpha", {
    type: "stack-target",
    gameId: enchantment.gameId,
    targetId: permanent.gameId
  });
  applyAction(room, "alpha", { type: "flow-pass-priority" });
  applyAction(room, "bravo", { type: "flow-pass-priority" });
  assert.equal(enchantment.zone, "battlefield");
  assert.equal(enchantment.stackTargetId, permanent.gameId);
});

test("oracle text can create a response-able ability stack item without moving its source", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  room.game.flow.activePlayerId = "alpha";
  room.game.flow.priorityPlayerId = "alpha";
  const source = room.game.cards.find((card) => card.ownerId === "alpha");
  source.zone = "battlefield";
  source.controllerId = "alpha";
  source.oracleText = "{T}: Draw a card.";

  applyAction(room, "alpha", { type: "activate-ability", gameId: source.gameId });
  const ability = room.game.cards.find((card) => card.isAbility);
  assert.ok(ability);
  assert.equal(ability.zone, "stack");
  assert.equal(ability.abilitySourceId, source.gameId);
  assert.equal(room.game.flow.priorityPlayerId, "alpha");
  assert.equal(publicState(room, "bravo").game.cards.find((card) => card.gameId === ability.gameId).isAbility, true);
  assert.throws(() => applyAction(room, "alpha", {
    type: "move",
    gameId: ability.gameId,
    zone: "battlefield"
  }), /resolve when both players pass priority/);

  applyAction(room, "alpha", { type: "flow-pass-priority" });
  applyAction(room, "bravo", { type: "flow-pass-priority" });
  assert.equal(room.game.cards.includes(ability), false);
  assert.equal(source.zone, "battlefield");
});

test("top activated ability can be resolved directly from the stack", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  room.game.flow.activePlayerId = "alpha";
  room.game.flow.priorityPlayerId = "alpha";
  const source = room.game.cards.find((card) => card.ownerId === "alpha");
  source.zone = "battlefield";
  source.controllerId = "alpha";
  source.oracleText = "{T}: Draw a card.";

  applyAction(room, "alpha", { type: "activate-ability", gameId: source.gameId });
  const firstAbility = room.game.cards.find((card) => card.isAbility);
  applyAction(room, "alpha", { type: "activate-ability", gameId: source.gameId });
  const secondAbility = room.game.cards.filter((card) => card.isAbility).at(-1);

  assert.throws(() => applyAction(room, "alpha", {
    type: "resolve-ability",
    gameId: firstAbility.gameId
  }), /Only the top ability/);
  applyAction(room, "alpha", { type: "resolve-ability", gameId: secondAbility.gameId });

  assert.equal(room.game.cards.includes(secondAbility), false);
  assert.equal(room.game.cards.includes(firstAbility), true);
  assert.equal(room.game.flow.priorityPlayerId, "alpha");
  assert.equal(room.game.flow.priorityKind, "stack");
  applyAction(room, "alpha", { type: "resolve-ability", gameId: firstAbility.gameId });
  assert.equal(room.game.cards.includes(firstAbility), false);
  assert.equal(source.zone, "battlefield");
  assert.equal(room.game.flow.priorityKind, "phase");
});

test("Power and Toughness counters replace base stats in live combat", () => {
  const room = createRoom();
  startReadyGame(room);
  const activePlayerId = room.game.flow.activePlayerId;
  const opponentId = activePlayerId === "alpha" ? "bravo" : "alpha";
  const creature = room.game.cards.find((card) => card.ownerId === activePlayerId);
  creature.zone = "combat";
  creature.controllerId = activePlayerId;
  creature.typeLine = "Creature";
  creature.power = "8";
  creature.toughness = "9";

  for (let count = 0; count < 4; count += 1) {
    applyAction(room, activePlayerId, { type: "counter", gameId: creature.gameId, name: "Power", amount: 1 });
  }
  applyAction(room, activePlayerId, { type: "counter", gameId: creature.gameId, name: "+1/+1", amount: 1 });
  applyAction(room, activePlayerId, {
    type: "combat-target",
    gameId: creature.gameId,
    targetId: `player:${opponentId}`
  });
  applyAction(room, activePlayerId, {
    type: "combat-damage",
    gameId: creature.gameId,
    targetAmount: 5,
    blockers: []
  });

  assert.equal(creature.counters.find((counter) => counter.name === "Power").count, 4);
  creature.zone = "combat";
  applyAction(room, activePlayerId, {
    type: "combat-target",
    gameId: creature.gameId,
    targetId: `player:${opponentId}`
  });
  assert.throws(() => applyAction(room, activePlayerId, {
    type: "combat-damage",
    gameId: creature.gameId,
    targetAmount: 6,
    blockers: []
  }), /exceed the creature's current power/);

  for (let count = 0; count < 4; count += 1) {
    applyAction(room, activePlayerId, { type: "counter", gameId: creature.gameId, name: "Power", amount: -1 });
  }
  applyAction(room, activePlayerId, { type: "counter", gameId: creature.gameId, name: "+1/+1", amount: -1 });
  applyAction(room, activePlayerId, { type: "counter", gameId: creature.gameId, name: "Toughness", amount: 1 });
  applyAction(room, activePlayerId, {
    type: "combat-target",
    gameId: creature.gameId,
    targetId: `player:${opponentId}`
  });
  assert.throws(() => applyAction(room, activePlayerId, {
    type: "combat-damage",
    gameId: creature.gameId,
    targetAmount: 1,
    blockers: []
  }), /exceed the creature's current power/);
});

test("a player can move their own card to their graveyard without priority", () => {
  const room = createRoom();
  startGame(room);
  for (const userId of ["alpha", "bravo"]) {
    applyAction(room, userId, { type: "opening-hand" });
    applyAction(room, userId, { type: "keep-hand" });
  }

  const activePlayerId = room.game.flow.activePlayerId;
  const opponentId = activePlayerId === "alpha" ? "bravo" : "alpha";
  applyAction(room, activePlayerId, { type: "flow-advance" });
  applyAction(room, activePlayerId, { type: "flow-pass-priority" });
  const card = room.game.cards.find((item) => item.ownerId === activePlayerId && item.zone === "hand");
  const priorityPlayerId = room.game.flow.priorityPlayerId;

  applyAction(room, activePlayerId, { type: "move", gameId: card.gameId, zone: "graveyard" });

  assert.equal(card.zone, "graveyard");
  assert.equal(room.game.flow.priorityPlayerId, priorityPlayerId);
  assert.throws(
    () => applyAction(room, activePlayerId, {
      type: "move",
      gameId: room.game.cards.find((item) => item.ownerId === opponentId).gameId,
      zone: "graveyard"
    }),
    /cannot be moved/
  );
});

test("the opponent can extend priority but the response timeout remains active", () => {
  const room = createRoom();
  startGame(room);
  for (const userId of ["alpha", "bravo"]) {
    applyAction(room, userId, { type: "opening-hand" });
    applyAction(room, userId, { type: "keep-hand" });
  }

  const activePlayerId = room.game.flow.activePlayerId;
  const opponentId = activePlayerId === "alpha" ? "bravo" : "alpha";
  applyAction(room, activePlayerId, { type: "flow-advance" });
  applyAction(room, activePlayerId, { type: "flow-pass-priority" });
  assert.equal(room.game.flow.priorityPlayerId, opponentId);
  assert.ok(room.game.flow.priorityDeadlineAt);
  const originalDeadline = Date.now() + 1000;
  room.game.flow.priorityDeadlineAt = originalDeadline;
  applyAction(room, opponentId, { type: "flow-hold-priority" });
  assert.equal(room.game.flow.priorityPlayerId, opponentId);
  assert.ok(room.game.flow.priorityDeadlineAt > originalDeadline);
  assert.ok(room.game.flow.priorityDeadlineAt - Date.now() > 179000);
  assert.equal(publicState(room, activePlayerId).game.flow.priorityDurationMs, 180000);
  assert.equal(publicState(room, activePlayerId).game.flow.priorityHeld, true);
  assert.equal(expirePriorityWindow(room, originalDeadline), false);
  assert.equal(publicState(room, activePlayerId).game.flow.step, "Upkeep");
  const heldDeadline = room.game.flow.priorityDeadlineAt;
  applyAction(room, opponentId, { type: "life", amount: 1 });
  assert.equal(room.game.flow.priorityDeadlineAt, heldDeadline);
  assert.equal(publicState(room, activePlayerId).game.flow.priorityDurationMs, 180000);
  assert.equal(publicState(room, activePlayerId).game.flow.priorityHeld, true);
  assert.equal(expirePriorityWindow(room, heldDeadline - 1), false);
  assert.equal(expirePriorityWindow(room, heldDeadline), true);
  assert.equal(publicState(room, activePlayerId).game.flow.step, "Draw step");
  assert.equal(publicState(room, activePlayerId).game.flow.priorityDurationMs, 5000);
  assert.equal(publicState(room, activePlayerId).game.flow.priorityHeld, false);
});

test("the active player can end their turn only with priority or during cleanup", () => {
  const room = createRoom();
  startGame(room);
  for (const userId of ["alpha", "bravo"]) {
    applyAction(room, userId, { type: "opening-hand" });
    applyAction(room, userId, { type: "keep-hand" });
  }

  const activePlayerId = room.game.flow.activePlayerId;
  const opponentId = activePlayerId === "alpha" ? "bravo" : "alpha";
  applyAction(room, activePlayerId, { type: "flow-advance" });
  assert.equal(room.game.flow.priorityPlayerId, activePlayerId);
  const damagedCard = room.game.cards.find((card) => card.ownerId === activePlayerId);
  damagedCard.markedDamage = 2;
  damagedCard.damageAssignment = { targetId: `player:${opponentId}`, targetAmount: 1, blockers: [] };
  damagedCard.attackTargetId = `player:${opponentId}`;
  assert.throws(() => applyAction(room, opponentId, { type: "flow-end-turn" }), /Only the active player/);

  applyAction(room, activePlayerId, { type: "flow-end-turn" });
  assert.equal(room.game.flow.activePlayerId, opponentId);
  assert.equal(room.game.flow.turnNumber, 2);
  assert.equal(room.game.flow.stepIndex, 0);
  assert.equal(room.game.flow.priorityPlayerId, null);
  assert.equal(damagedCard.markedDamage, 0);
  assert.equal(damagedCard.damageAssignment, null);
  assert.equal(damagedCard.attackTargetId, null);

  const responseRoom = createRoom();
  startGame(responseRoom);
  for (const userId of ["alpha", "bravo"]) {
    applyAction(responseRoom, userId, { type: "opening-hand" });
    applyAction(responseRoom, userId, { type: "keep-hand" });
  }
  const responseActivePlayerId = responseRoom.game.flow.activePlayerId;
  applyAction(responseRoom, responseActivePlayerId, { type: "flow-advance" });
  applyAction(responseRoom, responseActivePlayerId, { type: "flow-pass-priority" });
  assert.throws(
    () => applyAction(responseRoom, responseActivePlayerId, { type: "flow-end-turn" }),
    /when you have priority or during cleanup/
  );
});

test("an opponent priority window auto-passes at its server deadline", () => {
  const room = createRoom();
  startGame(room);
  for (const userId of ["alpha", "bravo"]) {
    applyAction(room, userId, { type: "opening-hand" });
    applyAction(room, userId, { type: "keep-hand" });
  }

  const activePlayerId = room.game.flow.activePlayerId;
  applyAction(room, activePlayerId, { type: "flow-advance" });
  applyAction(room, activePlayerId, { type: "flow-pass-priority" });
  const deadline = room.game.flow.priorityDeadlineAt;

  assert.equal(expirePriorityWindow(room, deadline - 1), false);
  assert.equal(room.game.flow.stepIndex, 1);
  assert.equal(expirePriorityWindow(room, deadline), true);
  assert.equal(publicState(room, activePlayerId).game.flow.step, "Draw step");
  assert.equal(room.game.flow.priorityPlayerId, activePlayerId);
  assert.equal(room.game.flow.priorityDeadlineAt, null);
});

test("online untap advances only the active player's selected tapped permanents", () => {
  const room = createRoom();
  startReadyGame(room);
  room.game.flow.started = true;
  const activePlayerId = room.game.flow.activePlayerId;
  const opponentId = activePlayerId === "alpha" ? "bravo" : "alpha";
  const activePermanents = room.game.cards.filter((card) => card.ownerId === activePlayerId).slice(0, 2);
  const opponentPermanent = room.game.cards.find((card) => card.ownerId === opponentId);
  for (const card of [...activePermanents, opponentPermanent]) {
    card.zone = "battlefield";
    card.tapped = true;
  }
  opponentPermanent.controllerId = opponentId;

  assert.throws(
    () => applyAction(room, activePlayerId, { type: "flow-advance" }),
    /Choose permanents to untap/
  );
  assert.throws(
    () => applyAction(room, activePlayerId, {
      type: "flow-advance",
      untapCardIds: [opponentPermanent.gameId]
    }),
    /only your tapped permanents/
  );

  applyAction(room, activePlayerId, {
    type: "flow-advance",
    untapCardIds: [activePermanents[0].gameId]
  });

  assert.equal(activePermanents[0].tapped, false);
  assert.equal(activePermanents[1].tapped, true);
  assert.equal(opponentPermanent.tapped, true);
  assert.equal(room.game.flow.stepIndex, 1);
});

test("online turn flow only ends after cleanup", () => {
  const room = createRoom();
  startGame(room);
  for (const userId of ["alpha", "bravo"]) {
    applyAction(room, userId, { type: "opening-hand" });
    applyAction(room, userId, { type: "keep-hand" });
  }

  const activePlayerId = room.game.flow.activePlayerId;
  while (publicState(room, activePlayerId).game.flow.step !== "Cleanup") {
    advanceToNextFlowStep(room);
  }
  assert.equal(publicState(room, activePlayerId).game.flow.step, "Cleanup");
  assert.throws(
    () => applyAction(room, activePlayerId === "alpha" ? "bravo" : "alpha", { type: "flow-end-turn" }),
    /Only the active player/
  );
  applyAction(room, activePlayerId, { type: "flow-end-turn" });
  assert.equal(room.game.flow.turnNumber, 2);
  assert.equal(publicState(room, activePlayerId).game.flow.step, "Untap step");
});

test("players can create shared tokens that cease to exist when moved off the battlefield", () => {
  const room = createRoom();
  startReadyGame(room);
  applyAction(room, "alpha", {
    type: "create-token",
    count: 2,
    token: {
      scryfallId: "token-id",
      name: "Goblin",
      imageUrl: "https://cards.scryfall.io/normal/front/token.jpg",
      typeLine: "Token Creature — Goblin",
      oracleText: "",
      faces: []
    }
  });

  const tokens = room.game.cards.filter((card) => card.isToken);
  assert.equal(tokens.length, 2);
  assert.ok(tokens.every((card) => card.ownerId === "alpha" && card.zone === "battlefield"));
  assert.ok(tokens.every((card) => card.counters.some((counter) =>
    counter.name === "Sick" && counter.kind === "keyword")));
  assert.equal(publicState(room, "bravo").game.cards.filter((card) => card.isToken).length, 2);

  applyAction(room, "alpha", { type: "move", gameId: tokens[0].gameId, zone: "combat" });
  assert.equal(room.game.cards.find((card) => card.gameId === tokens[0].gameId).zone, "combat");
  applyAction(room, "alpha", { type: "move", gameId: tokens[0].gameId, zone: "graveyard" });
  assert.equal(room.game.cards.some((card) => card.gameId === tokens[0].gameId), false);
  assert.equal(room.game.cards.filter((card) => card.isToken).length, 1);
});

test("token creation rejects invalid quantities without changing the game", () => {
  const room = createRoom();
  startReadyGame(room);
  const revision = room.revision;

  assert.throws(
    () => applyAction(room, "alpha", { type: "create-token", count: 21, token: {} }),
    /quantity must be between 1 and 20/
  );
  assert.equal(room.revision, revision);
  assert.equal(room.game.cards.some((card) => card.isToken), false);
});
