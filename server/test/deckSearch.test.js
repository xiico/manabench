const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const Deck = require("../src/models/Deck");
const User = require("../src/models/User");
const decksRouter = require("../src/routes/decks");

async function searchDecks(t) {
  const app = express();
  app.use("/api/decks", (req, _res, next) => {
    req.userId = "viewer-id";
    next();
  }, decksRouter);
  const server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));

  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${server.address().port}/api/decks/search?name=test`, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(body) }));
    }).on("error", reject);
  });
}

test("deck search returns commander images or the first available card image", async t => {
  const results = [
    {
      _id: { toString: () => "commander-deck" },
      name: "Commander deck",
      ownerId: "owner-id",
      updatedAt: "2026-01-01",
      cards: [
        { name: "First card", imageUrl: "first.jpg", isCommander: false },
        { name: "Commander", imageUrl: "commander.jpg", isCommander: true }
      ]
    },
    {
      _id: { toString: () => "regular-deck" },
      name: "Regular deck",
      ownerId: "owner-id",
      updatedAt: "2026-01-02",
      cards: [
        { name: "No image", imageUrl: "", isCommander: false },
        { name: "First image", imageUrl: "card.jpg", isCommander: false }
      ]
    }
  ];
  const deckQuery = { select() { return this; }, sort() { return this; }, limit() { return this; }, lean: async () => results };
  const userQuery = { select() { return this; }, lean: async () => [{ _id: { toString: () => "owner-id" }, username: "Builder" }] };
  t.mock.method(Deck, "find", () => deckQuery);
  t.mock.method(User, "find", () => userQuery);

  const response = await searchDecks(t);

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.map(deck => deck.previewCard), [
    { name: "Commander", imageUrl: "commander.jpg" },
    { name: "First image", imageUrl: "card.jpg" }
  ]);
});
