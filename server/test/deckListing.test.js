const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const Deck = require("../src/models/Deck");
const DeckGameResult = require("../src/models/DeckGameResult");
const decksRouter = require("../src/routes/decks");

test("saved deck listings include commander compatibility metadata", async () => {
  const originalDeckFind = Deck.find;
  const originalResultAggregate = DeckGameResult.aggregate;
  Deck.find = (filter) => {
    assert.deepEqual(filter, { ownerId: "current-user" });
    return {
      select(fields) {
        assert.equal(fields, "name status updatedAt cards.isCommander");
        return this;
      },
      sort() { return this; },
      lean() {
        return Promise.resolve([
          { _id: "deck-a", name: "Commander deck", status: "public", cards: [{ isCommander: true }] },
          { _id: "deck-b", name: "Constructed deck", status: "public", cards: [{ isCommander: false }] }
        ]);
      }
    };
  };
  DeckGameResult.aggregate = (pipeline) => {
    assert.deepEqual(pipeline[0].$match, {
      ownerId: "current-user",
      deckId: { $in: ["deck-a", "deck-b"] }
    });
    return Promise.resolve([{ _id: "deck-a", wins: 2, losses: 1, draws: 1 }]);
  };

  const app = express();
  app.use((req, _res, next) => {
    req.userId = "current-user";
    next();
  });
  app.use(decksRouter);
  const server = app.listen(0, "127.0.0.1");

  try {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [
      {
        _id: "deck-a", name: "Commander deck", status: "public", hasCommander: true,
        record: { wins: 2, losses: 1, draws: 1, games: 4, winRate: 0.5 }
      },
      {
        _id: "deck-b", name: "Constructed deck", status: "public", hasCommander: false,
        record: { wins: 0, losses: 0, draws: 0, games: 0, winRate: null }
      }
    ]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    Deck.find = originalDeckFind;
    DeckGameResult.aggregate = originalResultAggregate;
  }
});
