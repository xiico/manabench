const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeScryfallCard } = require("../src/scryfallCard");

test("normalizes Scryfall metadata used by search and shared deck refresh", () => {
  const card = normalizeScryfallCard({
    id: "card-id",
    name: "Sample Creature",
    mana_cost: "{1}{G}",
    mana_value: 2,
    colors: ["G"],
    color_identity: ["G"],
    keywords: ["Trample"],
    rarity: "rare",
    set: "tst",
    set_name: "Test Set",
    produced_mana: ["G"],
    type_line: "Creature — Elf",
    power: "3",
    toughness: "1",
    loyalty: "2",
    oracle_text: "Sample rules text.",
    image_uris: { normal: "https://cards.example/creature.jpg" }
  });

  assert.equal(card.id, "card-id");
  assert.equal(card.mana_cost, "{1}{G}");
  assert.equal(card.mana_value, 2);
  assert.deepEqual(card.colors, ["G"]);
  assert.deepEqual(card.color_identity, ["G"]);
  assert.deepEqual(card.keywords, ["Trample"]);
  assert.equal(card.rarity, "rare");
  assert.equal(card.set, "tst");
  assert.equal(card.setName, "Test Set");
  assert.deepEqual(card.producedMana, ["G"]);
  assert.equal(card.type_line, "Creature — Elf");
  assert.equal(card.power, "3");
  assert.equal(card.toughness, "1");
  assert.equal(card.loyalty, "2");
  assert.equal(card.oracleText, "Sample rules text.");
  assert.equal(card.imageUrl, "https://cards.example/creature.jpg");
});

test("normalizes face-level data when the card has multiple faces", () => {
  const card = normalizeScryfallCard({
    id: "double-face-id",
    name: "Day // Night",
    cmc: 3,
    color_identity: ["G"],
    card_faces: [
      {
        name: "Day",
        mana_cost: "{2}{G}",
        type_line: "Creature — Human",
        power: "2",
        toughness: "3",
        oracle_text: "Front text.",
        colors: ["G"],
        loyalty: "1",
        image_uris: { normal: "https://cards.example/day.jpg" }
      },
      {
        name: "Night",
        type_line: "Creature — Werewolf",
        power: "3",
        toughness: "3",
        oracle_text: "Back text.",
        colors: ["G"],
        image_uris: { normal: "https://cards.example/night.jpg" }
      }
    ]
  });

  assert.equal(card.mana_cost, "{2}{G}");
  assert.equal(card.mana_value, 3);
  assert.equal(card.imageUrl, "https://cards.example/day.jpg");
  assert.equal(card.oracleText, "Front text.\n\nBack text.");
  assert.equal(card.faces.length, 2);
  assert.equal(card.power, "2");
  assert.equal(card.toughness, "3");
  assert.equal(card.loyalty, "1");
  assert.equal(card.faces[1].power, "3");
  assert.equal(card.faces[0].manaCost, "{2}{G}");
  assert.equal(card.faces[0].loyalty, "1");
  assert.deepEqual(card.faces[0].colors, ["G"]);
});

test("normalizes Battle defense from Scryfall", () => {
  const card = normalizeScryfallCard({
    id: "battle-id",
    name: "Test Siege",
    type_line: "Battle — Siege",
    defense: "5"
  });

  assert.equal(card.defense, "5");
});
