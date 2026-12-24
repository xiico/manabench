import assert from "node:assert/strict";
import test from "node:test";
import { parseImportText } from "../src/deckImport.js";

test("parses quantity-first decklists", () => {
  assert.deepEqual(parseImportText("1 Lightning Bolt\n20 Mountain"), [
    { name: "Lightning Bolt", quantity: 1 },
    { name: "Mountain", quantity: 20 }
  ]);
});

test("continues parsing name-first decklists and card names with commas", () => {
  assert.deepEqual(parseImportText("Emrakul, the Aeons Torn, 2\nMountain, 20"), [
    { name: "Emrakul, the Aeons Torn", quantity: 2 },
    { name: "Mountain", quantity: 20 }
  ]);
});

test("reports unsupported and mixed decklist formats", () => {
  for (const text of ["Lightning Bolt x4", "Mountain, 20\n1 Lightning Bolt"]) {
    assert.throws(parseImportText.bind(null, text), { message: /isn't compatible/ });
  }
});
