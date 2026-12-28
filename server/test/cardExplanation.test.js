const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");
const Card = require("../src/models/Card");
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
  defense: null,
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

function mockCardCache(t, readCachedCard = async () => null) {
  t.mock.method(Card, "findOne", () => ({
    select() { return this; },
    lean: readCachedCard
  }));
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
  let savedCard;
  let usageLog;
  mockCardCache(t, async () => ({ ...card, imageUrl: "", metadataSource: "scryfall" }));
  t.mock.method(Card, "updateOne", (filter, update) => {
    assert.deepEqual(filter, { scryfallId: card.scryfallId });
    savedCard = update.$set;
    return Promise.resolve({ matchedCount: 1 });
  });
  t.mock.method(console, "info", (...args) => { usageLog = args; });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    apiRequest = { url, options, body: JSON.parse(options.body) };
    return new Response(JSON.stringify({
      output_text: "Trample can deal excess combat damage to the defending player.",
      id: "resp-success",
      usage: {
        input_tokens: 89,
        output_tokens: 34,
        total_tokens: 123,
        output_tokens_details: { reasoning_tokens: 7 }
      }
    }), {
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
  assert.deepEqual(usageLog, ["OpenAI card explanation token usage:", {
    requestId: null,
    responseId: "resp-success",
    inputTokens: 89,
    outputTokens: 34,
    totalTokens: 123,
    reasoningTokens: 7
  }]);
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
    defense: null,
    oracleText: "Trample",
    faces: [],
    faceIndex: 0
  });
  assert.equal(savedCard.rulesExplanation, response.body.explanation);
  assert.ok(savedCard.rulesExplanationCacheKey);
  assert.equal(savedCard.oracleText, undefined);
});

test("card explanations reuse a matching cached explanation", async t => {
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

  let storedCard = { ...card, imageUrl: "", metadataSource: "scryfall" };
  let apiCalls = 0;
  mockCardCache(t, async () => storedCard);
  t.mock.method(Card, "updateOne", (_filter, update) => {
    storedCard = { ...storedCard, ...update.$set };
    return Promise.resolve({ matchedCount: 1 });
  });
  t.mock.method(globalThis, "fetch", async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ output_text: "Cached rules explanation." }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  });

  const generated = await postExplanation(t, { token: userToken() });
  const cached = await postExplanation(t, { token: userToken() });

  assert.equal(generated.status, 200);
  assert.equal(cached.status, 200);
  assert.deepEqual(cached.body, { explanation: "Cached rules explanation." });
  assert.equal(apiCalls, 1);
});

test("card explanations use stored metadata instead of client-supplied card details", async t => {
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

  mockCardCache(t, async () => ({
    ...card,
    name: "Stored Creature",
    oracleText: "Stored Oracle text",
    imageUrl: "",
    metadataSource: "scryfall"
  }));
  let prompt;
  t.mock.method(Card, "updateOne", async () => ({ matchedCount: 1 }));
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    prompt = JSON.parse(JSON.parse(options.body).input);
    return new Response(JSON.stringify({ output_text: "Explanation." }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  });

  const response = await postExplanation(t, {
    body: { card: { ...card, name: "Forged Creature", oracleText: "Forged text" } },
    token: userToken()
  });

  assert.equal(response.status, 200);
  assert.equal(prompt.name, "Stored Creature");
  assert.equal(prompt.oracleText, "Stored Oracle text");
});

test("card explanation logs OpenAI diagnostics when a successful response has no text", async t => {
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

  const logs = [];
  let usageLog;
  mockCardCache(t);
  t.mock.method(console, "log", (...args) => logs.push(args));
  t.mock.method(console, "info", (...args) => { usageLog = args; });
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
    id: "resp-test",
    status: "incomplete",
    incomplete_details: { reason: "max_output_tokens" },
    usage: {
      input_tokens: 450,
      output_tokens: 500,
      total_tokens: 950,
      output_tokens_details: { reasoning_tokens: 500 }
    },
    output: [{ type: "message", status: "incomplete", content: [{ type: "refusal", refusal: "Unable to answer." }] }]
  }), {
    status: 200,
    headers: { "Content-Type": "application/json", "x-request-id": "req-test" }
  }));

  const response = await postExplanation(t, { token: userToken() });

  assert.equal(response.status, 502);
  assert.deepEqual(usageLog, ["OpenAI card explanation token usage:", {
    requestId: "req-test",
    responseId: "resp-test",
    inputTokens: 450,
    outputTokens: 500,
    totalTokens: 950,
    reasoningTokens: 500
  }]);
  const logEntry = JSON.parse(logs[0][0]);
  assert.equal(logEntry.level, "error");
  assert.equal(logEntry.event, "cards.explanation.empty_response");
  assert.equal(logEntry.error.message, "OpenAI returned no explanation text.");
  assert.deepEqual(logEntry.context, {
    requestId: "req-test",
    responseId: "resp-test",
    status: "incomplete",
    incompleteDetails: { reason: "max_output_tokens" },
    error: null,
    output: [{
      type: "message",
      status: "incomplete",
      content: [{ type: "refusal", refusal: "Unable to answer." }]
    }]
  });
});

test("card explanation logs OpenAI API error details", async t => {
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

  const logs = [];
  mockCardCache(t);
  t.mock.method(console, "log", (...args) => logs.push(args));
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
    error: { message: "The model is not available.", type: "invalid_request_error", code: "model_not_found", param: "model" }
  }), {
    status: 404,
    headers: { "Content-Type": "application/json", "x-request-id": "req-error" }
  }));

  const response = await postExplanation(t, { token: userToken() });

  assert.equal(response.status, 502);
  const logEntry = JSON.parse(logs[0][0]);
  assert.equal(logEntry.level, "error");
  assert.equal(logEntry.event, "cards.explanation.provider_error");
  assert.equal(logEntry.error.message, "OpenAI returned HTTP 404.");
  assert.deepEqual(logEntry.context, {
    httpStatus: 404,
    requestId: "req-error",
    error: {
      message: "The model is not available.",
      type: "invalid_request_error",
      code: "model_not_found",
      param: "model"
    },
    output: []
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
