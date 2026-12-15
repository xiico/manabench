const test = require("node:test");
const assert = require("node:assert/strict");
const { applyAction, publicState, startGame } = require("../src/multiplayer");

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
