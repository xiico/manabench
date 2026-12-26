const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const Card = require("../src/models/Card");
const Deck = require("../src/models/Deck");
const { hydrateDeckCards, insertMissingCardMetadata } = require("../src/deckCards");
const decksRouter = require("../src/routes/decks");

test("deck card entries store references and deck-specific fields only", () => {
  const deckCardSchema = Deck.schema.path("cards").schema;
  for (const field of ["name", "imageUrl", "typeLine", "manaCost", "oracleText", "faces"]) {
    assert.equal(deckCardSchema.path(field), undefined);
  }
  for (const field of ["scryfallId", "quantity", "isCommander"]) {
    assert.ok(deckCardSchema.path(field));
  }
  assert.equal(Card.schema.path("scryfallId").options.unique, true);
  assert.ok(Card.schema.path("oracleText"));
  assert.ok(Card.schema.path("defense"));
  assert.ok(Card.schema.path("rulesExplanation"));
});

test("deck hydration ignores legacy metadata when there is no card record", async t => {
  t.mock.method(Card, "find", () => ({ lean: async () => [] }));

  const deck = await hydrateDeckCards({ cards: [{
    scryfallId: "legacy-card",
    quantity: 2,
    isCommander: true,
    name: "Legacy name",
    oracleText: "Legacy rules text"
  }] });

  assert.deepEqual(deck.cards, [{
    scryfallId: "legacy-card",
    quantity: 2,
    isCommander: true
  }]);
});

test("Scryfall metadata ingestion inserts one shared card record per Scryfall ID", async t => {
  let operations;
  t.mock.method(Card, "bulkWrite", async value => { operations = value; });

  await insertMissingCardMetadata([
    { scryfallId: "shared-card", name: "Card", typeLine: "Creature" },
    { scryfallId: "shared-card", name: "Updated card name", typeLine: "Creature", defense: "4" },
    { scryfallId: "missing-name" }
  ]);

  assert.equal(operations.length, 1);
  assert.deepEqual(operations[0].updateOne.filter, { scryfallId: "shared-card" });
  assert.deepEqual(operations[0].updateOne.update.$setOnInsert, {
    scryfallId: "shared-card",
    name: "Updated card name",
    imageUrl: "",
    typeLine: "Creature",
    manaCost: "",
    manaValue: null,
    keywords: [],
    rarity: "",
    set: "",
    setName: "",
    producedMana: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: "4",
    colors: [],
    colorIdentity: [],
    metadataSource: "scryfall",
    oracleText: "",
    faces: []
  });
});

test("deck hydration fetches and stores missing Battle defense from Scryfall", async t => {
  const scryfallId = "battle-card-id";
  let savedCard;
  t.mock.method(Card, "find", () => ({ lean: async () => [{
    scryfallId,
    name: "Siege",
    typeLine: "Battle — Siege",
    defense: null
  }] }));
  t.mock.method(Card, "findOneAndUpdate", (_filter, update) => {
    savedCard = update.$set;
    return { lean: async () => savedCard };
  });
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(String(url), `https://api.scryfall.com/cards/${scryfallId}`);
    return new Response(JSON.stringify({
      id: scryfallId,
      name: "Siege",
      type_line: "Battle — Siege",
      defense: "5"
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });

  const deck = await hydrateDeckCards({ cards: [{ scryfallId, quantity: 1 }] });

  assert.equal(deck.cards[0].defense, "5");
  assert.equal(savedCard.defense, "5");
});

test("refreshing a deck card stores Scryfall metadata in the shared cards collection", async t => {
  const scryfallId = "11111111-1111-4111-8111-111111111111";
  const deck = { cards: [{ scryfallId, quantity: 3, isCommander: true }] };
  let savedCard;
  t.mock.method(Deck, "findOne", async filter => {
    assert.deepEqual(filter, { _id: "aaaaaaaaaaaaaaaaaaaaaaaa", ownerId: "owner-id" });
    return deck;
  });
  t.mock.method(Card, "findOneAndUpdate", (filter, update) => {
    assert.deepEqual(filter, { scryfallId });
    savedCard = { ...update.$set };
    return { lean: async () => savedCard };
  });
  t.mock.method(Card, "find", () => ({ lean: async () => [savedCard] }));
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(String(url), `https://api.scryfall.com/cards/${scryfallId}`);
    return new Response(JSON.stringify({
      id: scryfallId,
      name: "Fresh Card",
      type_line: "Creature - Test",
      mana_cost: "{1}{G}",
      mana_value: 2,
      image_uris: { normal: "https://cards.example/fresh.jpg" },
      oracle_text: "Rules text"
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });

  const app = express();
  app.use(express.json());
  app.use("/api/decks", (req, _res, next) => {
    req.userId = "owner-id";
    next();
  }, decksRouter);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  const response = await new Promise((resolve, reject) => {
    const request = http.request({
      hostname: "127.0.0.1",
      port: server.address().port,
      path: `/api/decks/aaaaaaaaaaaaaaaaaaaaaaaa/cards/${scryfallId}/refresh`,
      method: "POST",
      headers: { "Content-Type": "application/json" }
    }, incoming => {
      let body = "";
      incoming.setEncoding("utf8");
      incoming.on("data", chunk => { body += chunk; });
      incoming.on("end", () => resolve({ status: incoming.statusCode, json: JSON.parse(body) }));
    });
    request.on("error", reject);
    request.end("{}");
  });

  assert.equal(response.status, 200);
  assert.equal(savedCard.name, "Fresh Card");
  assert.equal(savedCard.typeLine, "Creature - Test");
  assert.equal(savedCard.oracleText, "Rules text");
  assert.deepEqual(response.json, {
    name: "Fresh Card",
    imageUrl: "https://cards.example/fresh.jpg",
    typeLine: "Creature - Test",
    manaCost: "{1}{G}",
    manaValue: 2,
    keywords: [],
    rarity: "",
    set: "",
    setName: "",
    producedMana: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
    colors: [],
    colorIdentity: [],
    metadataSource: "scryfall",
    oracleText: "Rules text",
    faces: [],
    scryfallId,
    quantity: 3,
    isCommander: true
  });
});
