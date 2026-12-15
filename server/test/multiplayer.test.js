const test = require("node:test");
const assert = require("node:assert/strict");
const { applyAction, peekLibrary, publicState, startGame } = require("../src/multiplayer");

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

test("private hands, libraries, and face-down cards stay hidden from the opponent", () => {
  const room = createRoom();
  startGame(room);

  applyAction(room, "alpha", { type: "draw", count: 1 });
  const bravoView = publicState(room, "bravo");
  assert.equal(bravoView.players.find((player) => player.isSelf).handCount, 0);
  assert.equal(bravoView.players.find((player) => !player.isSelf).handCount, 1);
  assert.equal(bravoView.game.cards.some((card) => card.name === "Alpha One"), false);

  const hiddenCard = room.game.cards.find((card) => card.ownerId === "alpha" && card.zone === "library");
  hiddenCard.zone = "battlefield";
  hiddenCard.faceDown = true;
  const faceDownView = publicState(room, "bravo").game.cards.find((card) => card.gameId === hiddenCard.gameId);
  assert.equal(faceDownView.name, "Face-down card");
  assert.equal(faceDownView.imageUrl, "");
  assert.deepEqual(faceDownView.faces, []);
});

test("game actions update shared state and cannot modify another player's cards", () => {
  const room = createRoom();
  startGame(room);

  applyAction(room, "alpha", { type: "draw", count: 1 });
  const handCard = room.game.cards.find((card) => card.ownerId === "alpha" && card.zone === "hand");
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

test("scry and surveil inspect only the player's top card and resolve valid choices", () => {
  const room = createRoom();
  startGame(room);

  const alpha = room.game.players.find((player) => player.userId === "alpha");
  const bravo = room.game.players.find((player) => player.userId === "bravo");
  const alphaTop = alpha.library.at(-1);
  const bravoTop = bravo.library.at(-1);
  const peekedCard = peekLibrary(room, "alpha", "scry");

  assert.equal(peekedCard.gameId, alphaTop);
  assert.equal(publicState(room, "bravo").game.cards.some((card) => card.gameId === alphaTop), false);
  assert.throws(() => peekLibrary(room, "alpha", "mill"), /Invalid library action/);
  assert.throws(
    () => applyAction(room, "alpha", { type: "library-look", method: "scry", gameId: bravoTop, destination: "top" }),
    /no longer on top/
  );

  applyAction(room, "alpha", { type: "library-look", method: "scry", gameId: alphaTop, destination: "bottom" });
  assert.equal(alpha.library[0], alphaTop);
  assert.equal(alpha.library.at(-1), alpha.library.find((gameId) => gameId !== alphaTop));

  const surveilTop = alpha.library.at(-1);
  applyAction(room, "alpha", { type: "library-look", method: "surveil", gameId: surveilTop, destination: "graveyard" });
  assert.equal(alpha.library.includes(surveilTop), false);
  assert.equal(room.game.cards.find((card) => card.gameId === surveilTop).zone, "graveyard");
  assert.throws(
    () => applyAction(room, "alpha", { type: "library-look", method: "surveil", gameId: surveilTop, destination: "graveyard" }),
    /no longer on top/
  );
});

test("a player can control their own card on the opponent battlefield and attach it to an opponent permanent", () => {
  const room = createRoom();
  startGame(room);

  applyAction(room, "alpha", { type: "draw", count: 1 });
  const alphaCard = room.game.cards.find((card) => card.ownerId === "alpha" && card.zone === "hand");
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
  startGame(room);

  const alphaCard = room.game.cards.find((card) => card.ownerId === "alpha");
  const bravoCard = room.game.cards.find((card) => card.ownerId === "bravo");
  alphaCard.zone = "battlefield";
  bravoCard.zone = "hand";

  assert.throws(
    () => applyAction(room, "alpha", { type: "group", firstId: alphaCard.gameId, secondId: bravoCard.gameId }),
    /cannot be grouped/
  );
});
