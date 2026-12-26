import assert from "node:assert/strict";
import test from "node:test";
import { matchImportedCard, parseImportText } from "../src/deckImport.js";

test("parses quantity-first decklists", () => {
  assert.deepEqual(parseImportText("1 Lightning Bolt\n20 Mountain"), [
    { name: "Lightning Bolt", quantity: 1 },
    { name: "Mountain", quantity: 20 }
  ]);
});

test("parses set and collector number selectors", () => {
  assert.deepEqual(parseImportText("1 Winota, Joiner of Forces (IKO) 349\n20 Mountain"), [
    { name: "Winota, Joiner of Forces", set: "iko", collectorNumber: "349", quantity: 1 },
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

test("matches imported double-faced cards by their exact face names", () => {
  const grandEvolution = {
    id: "grand-evolution",
    name: "Vorinclex // The Grand Evolution",
    faces: [{ name: "Vorinclex" }, { name: "The Grand Evolution" }]
  };
  const monstrousRaider = {
    id: "monstrous-raider",
    name: "Vorinclex, Monstrous Raider",
    faces: []
  };

  assert.equal(matchImportedCard("Vorinclex", [monstrousRaider, grandEvolution]), grandEvolution);
  assert.equal(matchImportedCard("Vorinclex, Monstrous Raider", [grandEvolution, monstrousRaider]), monstrousRaider);
});

test("does not guess when multiple imported cards share a face name", () => {
  const cards = [
    { id: "first", name: "Front // Back One", faces: [{ name: "Front" }] },
    { id: "second", name: "Front // Back Two", faces: [{ name: "Front" }] }
  ];

  assert.equal(matchImportedCard("Front", cards), null);
});

test("matches a requested set and collector number", () => {
  const print = { id: "winota-iko", name: "Winota, Joiner of Forces", set: "iko", collectorNumber: "349" };
  const otherPrint = { id: "winota-promo", name: "Winota, Joiner of Forces", set: "piko", collectorNumber: "3" };

  assert.equal(matchImportedCard({ name: print.name, set: "iko", collectorNumber: "349" }, [otherPrint, print]), print);
});
