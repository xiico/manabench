import assert from "node:assert/strict";
import test from "node:test";
import {
  isLegendaryCreature,
  normalizeCommanderSelection,
  toggleCommanderSelection
} from "../src/deckUtils.js";

test("recognizes legendary creatures as commander-eligible", () => {
  assert.equal(isLegendaryCreature("Legendary Creature — Human Wizard"), true);
  assert.equal(isLegendaryCreature("Legendary Artifact Creature — Golem"), true);
});

test("does not treat nonlegendary creatures or legendary noncreatures as eligible", () => {
  assert.equal(isLegendaryCreature("Creature — Human"), false);
  assert.equal(isLegendaryCreature("Legendary Planeswalker — Jace"), false);
});

test("allows up to two legendary creatures as commanders and allows deselection", () => {
  const cards = [
    { typeLine: "Legendary Creature — Human", isCommander: false },
    { typeLine: "Legendary Creature — Elf", isCommander: false },
    { typeLine: "Legendary Creature — Dragon", isCommander: false }
  ];

  toggleCommanderSelection(cards, cards[0]);
  toggleCommanderSelection(cards, cards[1]);
  toggleCommanderSelection(cards, cards[2]);
  assert.deepEqual(cards.map(card => card.isCommander), [true, true, false]);

  toggleCommanderSelection(cards, cards[0]);
  toggleCommanderSelection(cards, cards[2]);
  assert.deepEqual(cards.map(card => card.isCommander), [false, true, true]);
});

test("normalizes saved decks to at most two eligible commanders", () => {
  const cards = [
    { typeLine: "Legendary Creature — Human", isCommander: true },
    { typeLine: "Legendary Planeswalker — Jace", isCommander: true },
    { typeLine: "Legendary Creature — Elf", isCommander: true },
    { typeLine: "Legendary Creature — Dragon", isCommander: true }
  ];

  assert.deepEqual(normalizeCommanderSelection(cards).map(card => card.isCommander), [
    true, false, true, false
  ]);
});
