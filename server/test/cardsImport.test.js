const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const Card = require("../src/models/Card");
const cardsRouter = require("../src/routes/cards");

async function postToCardCollection(t, payload) {
  const app = express();
  app.use(express.json());
  app.use("/api/cards", cardsRouter);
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
      path: "/api/cards/collection",
      method: "POST",
      headers: { "Content-Type": "application/json" }
    }, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({
        status: response.statusCode,
        retryAfter: response.headers["retry-after"],
        body: JSON.parse(body)
      }));
    });
    request.on("error", reject);
    request.end(JSON.stringify(payload));
  });
}

test("card collection rejects invalid name lists", async t => {
  const response = await postToCardCollection(t, { names: [] });

  assert.equal(response.status, 400);
  assert.match(response.body.error, /1 and 250/);
});

test("card collection batches Scryfall name lookups and normalizes results", async t => {
  const requestedBatches = [];
  let storedCards;
  t.mock.method(Card, "bulkWrite", async operations => { storedCards = operations; });
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const { identifiers } = JSON.parse(options.body);
    requestedBatches.push(identifiers);
    return new Response(JSON.stringify({
      data: identifiers.map((identifier, index) => ({
        id: `${requestedBatches.length}-${index}`,
        name: identifier.name,
        type_line: "Creature",
        mana_value: 1
      })),
      not_found: []
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });

  const names = ["Emrakul, the Aeons Torn", ...Array.from({ length: 75 }, (_, index) => `Card ${index}`)];
  const response = await postToCardCollection(t, { names });

  assert.equal(response.status, 200);
  assert.deepEqual(requestedBatches.map(batch => batch.length), [75, 1]);
  assert.deepEqual(requestedBatches[0][0], { name: "Emrakul, the Aeons Torn" });
  assert.deepEqual(requestedBatches[1][0], { name: "Card 74" });
  assert.equal(response.body.data.length, 76);
  assert.equal(response.body.data[0].name, "Emrakul, the Aeons Torn");
  assert.equal(response.body.data[0].type_line, "Creature");
  assert.equal(storedCards.length, 76);
  assert.equal(storedCards[0].updateOne.filter.scryfallId, "1-0");
  assert.equal(storedCards[0].updateOne.update.$setOnInsert.name, "Emrakul, the Aeons Torn");
});

test("card collection looks up a specific set and collector number", async t => {
  let requestedIdentifiers;
  t.mock.method(Card, "bulkWrite", async () => {});
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    requestedIdentifiers = JSON.parse(options.body).identifiers;
    return new Response(JSON.stringify({
      data: [{
        id: "winota-iko",
        name: "Winota, Joiner of Forces",
        set: "iko",
        set_name: "Ikoria: Lair of Behemoths",
        collector_number: "349"
      }],
      not_found: []
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });

  const response = await postToCardCollection(t, {
    identifiers: [{ set: "IKO", collector_number: "349" }]
  });

  assert.equal(response.status, 200);
  assert.deepEqual(requestedIdentifiers, [{ set: "iko", collector_number: "349" }]);
  assert.equal(response.body.data[0].collectorNumber, "349");
});

test("card search stores normalized Scryfall metadata in the cards collection", async t => {
  let storedCards;
  t.mock.method(Card, "bulkWrite", async operations => { storedCards = operations; });
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
    data: [{
      id: "scryfall-card-id",
      name: "Search Result",
      type_line: "Creature",
      oracle_text: "Rules text",
      image_uris: { normal: "https://cards.example/card.jpg" }
    }]
  }), { status: 200, headers: { "Content-Type": "application/json" } }));

  const app = express();
  app.use("/api/cards", cardsRouter);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const response = await new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${server.address().port}/api/cards/search?q=search`, incoming => {
      let body = "";
      incoming.setEncoding("utf8");
      incoming.on("data", chunk => { body += chunk; });
      incoming.on("end", () => resolve({ status: incoming.statusCode, body: JSON.parse(body) }));
    }).on("error", reject);
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.data[0].name, "Search Result");
  assert.equal(storedCards[0].updateOne.filter.scryfallId, "scryfall-card-id");
  assert.equal(storedCards[0].updateOne.update.$setOnInsert.oracleText, "Rules text");
});

test("card collection rate-limits repeated imports with a retry delay", async t => {
  const responses = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    responses.push(await postToCardCollection(t, { names: [] }));
  }

  const limitedResponse = responses.find(response => response.status === 429);
  assert.ok(limitedResponse);
  assert.equal(limitedResponse.body.error, "Too many imports. Try again in a minute.");
  assert.equal(limitedResponse.retryAfter, "60");
});
