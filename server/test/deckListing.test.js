const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const Deck = require("../src/models/Deck");
const decksRouter = require("../src/routes/decks");

test("saved deck listings include commander compatibility metadata", async () => {
  const originalDeckFind = Deck.find;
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
      { _id: "deck-a", name: "Commander deck", status: "public", hasCommander: true },
      { _id: "deck-b", name: "Constructed deck", status: "public", hasCommander: false }
    ]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    Deck.find = originalDeckFind;
  }
});
