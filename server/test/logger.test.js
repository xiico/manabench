const test = require("node:test");
const assert = require("node:assert/strict");
const { logError } = require("../src/logger");

test("logError writes structured error details to stdout", () => {
  const originalLog = console.log;
  let output;
  console.log = (line) => {
    output = line;
  };

  try {
    logError("test.failure", new Error("Example failure"), { operation: "example" });
  } finally {
    console.log = originalLog;
  }

  const entry = JSON.parse(output);
  assert.equal(Number.isNaN(Date.parse(entry.timestamp)), false);
  assert.equal(entry.level, "error");
  assert.equal(entry.event, "test.failure");
  assert.deepEqual(entry.context, { operation: "example" });
  assert.equal(entry.error.message, "Example failure");
  assert.match(entry.error.stack, /Example failure/);
});
