const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");
const cardsRouter = require("../src/routes/cards");
const { jwtSecret } = require("../src/middleware/requireAuth");

const card = {
  scryfallId: "test-card-id",
  name: "Sample Creature",
  manaCost: "{1}{G}",
  manaValue: 2,
  colors: ["G"],
  colorIdentity: ["G"],
  keywords: ["Trample"],
  rarity: "rare",
  set: "tst",
  setName: "Test Set",
  producedMana: [],
  typeLine: "Creature — Elf",
  power: "3",
  toughness: "1",
  loyalty: null,
  oracleText: "Trample",
  faces: [],
  faceIndex: 0
};

async function postExplanation(t, { body = { card }, token } = {}) {
  const app = express();
  app.use(express.json());
  app.use("/api/cards", cardsRouter);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));

  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: "127.0.0.1",
      port: server.address().port,
      path: "/api/cards/explain",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      }
    }, response => {
      let responseBody = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { responseBody += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(responseBody) }));
    });
    request.on("error", reject);
    request.end(JSON.stringify(body));
  });
}

function userToken() {
  return jwt.sign({ sub: "test-user" }, jwtSecret, { expiresIn: "1h" });
}

test("card explanations require an authenticated session", async t => {
  const response = await postExplanation(t);

  assert.equal(response.status, 401);
  assert.match(response.body.error, /Sign in/);
});

test("card explanations send relevant metadata to the configured OpenAI model", async t => {
  const previousApiKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  t.after(() => {
    if (previousApiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousApiKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
  });
  process.env.OPENAI_API_KEY = "test-api-key";
  process.env.OPENAI_MODEL = "test-model";

  let apiRequest;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    apiRequest = { url, options, body: JSON.parse(options.body) };
    return new Response(JSON.stringify({ output_text: "Trample can deal excess combat damage to the defending player." }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  });

  const response = await postExplanation(t, { token: userToken() });

  assert.equal(response.status, 200);
  assert.match(response.body.explanation, /Trample/);
  assert.equal(apiRequest.url, "https://api.openai.com/v1/responses");
  assert.equal(apiRequest.options.headers.Authorization, "Bearer test-api-key");
  assert.equal(apiRequest.body.model, "test-model");
  assert.deepEqual(JSON.parse(apiRequest.body.input), {
    name: "Sample Creature",
    scryfallId: "test-card-id",
    manaCost: "{1}{G}",
    manaValue: 2,
    colors: ["G"],
    colorIdentity: ["G"],
    keywords: ["Trample"],
    rarity: "rare",
    set: "tst",
    setName: "Test Set",
    producedMana: [],
    typeLine: "Creature — Elf",
    power: "3",
    toughness: "1",
    loyalty: null,
    oracleText: "Trample",
    faces: [],
    faceIndex: 0
  });
});

test("card explanations reject invalid or missing Oracle metadata", async t => {
  const response = await postExplanation(t, {
    body: { card: { ...card, oracleText: "", faces: [{ ...card, oracleText: "" }] } },
    token: userToken()
  });

  assert.equal(response.status, 400);
  assert.match(response.body.error, /Oracle text/);
});
