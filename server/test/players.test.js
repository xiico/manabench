const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const Deck = require("../src/models/Deck");
const User = require("../src/models/User");
const playersRouter = require("../src/routes/players");

function queryResult(value) {
  return {
    select() { return this; },
    sort() { return this; },
    lean() { return Promise.resolve(value); }
  };
}

test("available player decks include format metadata without exposing cards", async () => {
  const originalUserFind = User.find;
  const originalDeckFind = Deck.find;
  User.find = (filter) => {
    assert.deepEqual(filter, { _id: { $ne: "current-user" } });
    return queryResult([
      { _id: "player-a", username: "Alpha" },
      { _id: "player-b", username: "Bravo" }
    ]);
  };
  Deck.find = (filter) => {
    assert.deepEqual(filter, { ownerId: { $in: ["player-a", "player-b"] } });
    return queryResult([
      { _id: "deck-a", name: "Alpha deck", ownerId: "player-a", updatedAt: new Date("2026-01-01"), cards: [{ isCommander: true }] },
      { _id: "deck-b", name: "Bravo deck", ownerId: "player-b", updatedAt: new Date("2026-01-02"), cards: [{ isCommander: false }] }
    ]);
  };

  const app = express();
  app.use((req, _res, next) => {
    req.userId = "current-user";
    next();
  });
  app.use(playersRouter);
  const server = app.listen(0, "127.0.0.1");

  try {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/decks`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [
      {
        id: "deck-a",
        name: "Alpha deck",
        ownerId: "player-a",
        ownerUsername: "Alpha",
        updatedAt: "2026-01-01T00:00:00.000Z",
        hasCommander: true
      },
      {
        id: "deck-b",
        name: "Bravo deck",
        ownerId: "player-b",
        ownerUsername: "Bravo",
        updatedAt: "2026-01-02T00:00:00.000Z",
        hasCommander: false
      }
    ]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    User.find = originalUserFind;
    Deck.find = originalDeckFind;
  }
});
