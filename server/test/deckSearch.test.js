const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const Deck = require("../src/models/Deck");
const Card = require("../src/models/Card");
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

async function getCardPrints(t, scryfallId) {
  const app = express();
  app.use("/api/decks", (req, _res, next) => {
    req.userId = "owner-id";
    next();
  }, decksRouter);
  const server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));

  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${server.address().port}/api/decks/aaaaaaaaaaaaaaaaaaaaaaaa/cards/${encodeURIComponent(scryfallId)}/prints`, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(body) }));
    }).on("error", reject);
  });
}

async function deleteDeckRequest(t, deckId) {
  const app = express();
  app.use("/api/decks", (req, _res, next) => {
    req.userId = "owner-id";
    next();
  }, decksRouter);
  const server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));

  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: "127.0.0.1",
      port: server.address().port,
      path: `/api/decks/${encodeURIComponent(deckId)}`,
      method: "DELETE"
    }, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(body) }));
    });
    request.on("error", reject);
    request.end();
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
        { scryfallId: "first-card", isCommander: false },
        { scryfallId: "commander", isCommander: true }
      ]
    },
    {
      _id: { toString: () => "regular-deck" },
      name: "Regular deck",
      ownerId: "owner-id",
      updatedAt: "2026-01-02",
      cards: [
        { scryfallId: "no-image", isCommander: false },
        { scryfallId: "first-image", isCommander: false }
      ]
    }
  ];
  const deckQuery = { select() { return this; }, sort() { return this; }, limit() { return this; }, lean: async () => results };
  const userQuery = { select() { return this; }, lean: async () => [{ _id: { toString: () => "owner-id" }, username: "Builder" }] };
  const cardQuery = { select() { return this; }, lean: async () => [
    { scryfallId: "first-card", name: "First card", imageUrl: "first.jpg" },
    { scryfallId: "commander", name: "Commander", imageUrl: "commander.jpg" },
    { scryfallId: "no-image", name: "No image", imageUrl: "" },
    { scryfallId: "first-image", name: "First image", imageUrl: "card.jpg" }
  ] };
  t.mock.method(Deck, "find", () => deckQuery);
  t.mock.method(Card, "find", () => cardQuery);
  t.mock.method(User, "find", () => userQuery);

  const response = await searchDecks(t);

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.map(deck => deck.previewCard), [
    { name: "Commander", imageUrl: "commander.jpg" },
    { name: "First image", imageUrl: "card.jpg" }
  ]);
});

test("deck deletion removes only a deck owned by the signed-in user", async t => {
  const deckId = "aaaaaaaaaaaaaaaaaaaaaaaa";
  t.mock.method(Deck, "findOneAndDelete", async filter => {
    assert.deepEqual(filter, { _id: deckId, ownerId: "owner-id" });
    return { _id: deckId };
  });

  const response = await deleteDeckRequest(t, deckId);

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { deleted: true });
});

test("deck deletion returns not found for invalid or unowned decks", async t => {
  let deleteCalled = false;
  t.mock.method(Deck, "findOneAndDelete", async () => {
    deleteCalled = true;
    return null;
  });

  const invalidIdResponse = await deleteDeckRequest(t, "not-an-id");
  const unownedDeckResponse = await deleteDeckRequest(t, "aaaaaaaaaaaaaaaaaaaaaaaa");

  assert.equal(invalidIdResponse.status, 404);
  assert.equal(unownedDeckResponse.status, 404);
  assert.deepEqual(invalidIdResponse.body, { error: "Deck not found." });
  assert.deepEqual(unownedDeckResponse.body, { error: "Deck not found." });
  assert.equal(deleteCalled, true);
});

test("card print lookup requires ownership and returns normalized print details", async t => {
  const scryfallId = "11111111-1111-4111-8111-111111111111";
  const deck = { cards: [{ scryfallId }] };
  t.mock.method(Card, "bulkWrite", async () => ({}));
  t.mock.method(Deck, "findOne", filter => {
    assert.deepEqual(filter, { _id: "aaaaaaaaaaaaaaaaaaaaaaaa", ownerId: "owner-id" });
    return { lean: async () => deck };
  });
  const requestedUrls = [];
  t.mock.method(globalThis, "fetch", async url => {
    requestedUrls.push(String(url));
    if (requestedUrls.length === 1) {
      assert.equal(requestedUrls[0], `https://api.scryfall.com/cards/${scryfallId}`);
      return new Response(JSON.stringify({ oracle_id: "33333333-3333-4333-8333-333333333333" }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    const printsUrl = new URL(requestedUrls[1]);
    assert.equal(printsUrl.origin, "https://api.scryfall.com");
    assert.equal(printsUrl.pathname, "/cards/search");
    assert.equal(printsUrl.searchParams.get("q"), "oracleid:33333333-3333-4333-8333-333333333333");
    assert.equal(printsUrl.searchParams.get("unique"), "prints");
    return new Response(JSON.stringify({ data: [{
      id: "22222222-2222-4222-8222-222222222222",
      name: "Lightning Bolt",
      set: "lea",
      set_name: "Limited Edition Alpha",
      collector_number: "161",
      released_at: "1993-08-05",
      lang: "en",
      image_uris: { normal: "https://cards.example/bolt.jpg" }
    }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  });

  const response = await getCardPrints(t, scryfallId);

  assert.equal(response.status, 200);
  assert.deepEqual(response.body[0], {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Lightning Bolt",
    mana_cost: "",
    mana_value: null,
    colors: [],
    color_identity: [],
    keywords: [],
    rarity: "",
    producedMana: [],
    type_line: "",
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
    oracleText: "",
    faces: [],
    imageUrl: "https://cards.example/bolt.jpg",
    set: "lea",
    setName: "Limited Edition Alpha",
    collectorNumber: "161",
    releasedAt: "1993-08-05",
    language: "en"
  });
});

test("card print lookup does not fetch prints for a deck the user does not own", async t => {
  let fetchCalled = false;
  t.mock.method(Deck, "findOne", filter => {
    assert.deepEqual(filter, { _id: "aaaaaaaaaaaaaaaaaaaaaaaa", ownerId: "owner-id" });
    return { lean: async () => null };
  });
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalled = true;
    throw new Error("Should not fetch prints for another user's deck");
  });

  const response = await getCardPrints(t, "11111111-1111-4111-8111-111111111111");

  assert.equal(response.status, 404);
  assert.equal(fetchCalled, false);
});
