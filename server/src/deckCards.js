const Card = require("./models/Card");
const { normalizeScryfallCard } = require("./scryfallCard");

const cardMetadataFields = [
  "name",
  "imageUrl",
  "typeLine",
  "manaCost",
  "manaValue",
  "keywords",
  "rarity",
  "set",
  "setName",
  "producedMana",
  "power",
  "toughness",
  "loyalty",
  "defense",
  "colors",
  "colorIdentity",
  "metadataSource",
  "oracleText",
  "faces"
];

function normalizeCardMetadata(card) {
  if (!card || typeof card.scryfallId !== "string" || !card.scryfallId ||
    typeof card.name !== "string" || !card.name.trim()) return null;

  return {
    scryfallId: card.scryfallId,
    name: card.name,
    imageUrl: card.imageUrl || "",
    typeLine: card.typeLine || card.type_line || "",
    manaCost: card.manaCost || card.mana_cost || "",
    manaValue: card.manaValue ?? card.mana_value ?? null,
    keywords: card.keywords || [],
    rarity: card.rarity || "",
    set: card.set || "",
    setName: card.setName || card.set_name || "",
    producedMana: card.producedMana || [],
    power: card.power ?? null,
    toughness: card.toughness ?? null,
    loyalty: card.loyalty ?? null,
    defense: card.defense ?? null,
    colors: card.colors || [],
    colorIdentity: card.colorIdentity || card.color_identity || [],
    metadataSource: card.metadataSource || "scryfall",
    oracleText: card.oracleText || "",
    faces: Array.isArray(card.faces) ? card.faces : []
  };
}

async function insertMissingCardMetadata(cards) {
  const metadataById = new Map();
  for (const card of Array.isArray(cards) ? cards : []) {
    const metadata = normalizeCardMetadata(card);
    if (metadata) metadataById.set(metadata.scryfallId, metadata);
  }
  await Promise.all([...metadataById.values()].map(metadata => new Card(metadata).validate()));
  const operations = [...metadataById.values()].map(metadata => ({
    updateOne: {
      filter: { scryfallId: metadata.scryfallId },
      update: { $setOnInsert: metadata },
      upsert: true
    }
  }));
  if (operations.length) await Card.bulkWrite(operations, { ordered: true });
}

async function upsertCardMetadata(card) {
  const metadata = normalizeCardMetadata(card);
  if (!metadata) throw new Error("Valid card metadata is required.");
  return Card.findOneAndUpdate(
    { scryfallId: metadata.scryfallId },
    { $set: metadata },
    { upsert: true, returnDocument: "after", runValidators: true }
  ).lean();
}

function publicCardMetadata(card) {
  if (!card) return {};
  return Object.fromEntries(cardMetadataFields.map(field => [field, card[field]]));
}

async function fetchBattleDefense(scryfallId) {
  let response;
  let payload;
  try {
    response = await fetch(`https://api.scryfall.com/cards/${encodeURIComponent(scryfallId)}`, {
      headers: { Accept: "application/json", "User-Agent": "ManaBench/1.0" },
      signal: AbortSignal.timeout(10000)
    });
    payload = await response.json();
  } catch (error) {
    throw new Error(`Could not retrieve Battle defense from Scryfall for ${scryfallId}: ${error.message}`);
  }
  if (!response.ok) {
    throw new Error(`Could not retrieve Battle defense from Scryfall for ${scryfallId}: ${payload.details || response.statusText}`);
  }

  const refreshed = normalizeScryfallCard(payload);
  if (!/\bBattle\b/i.test(refreshed.type_line) || !/^\d+$/.test(String(refreshed.defense ?? ""))) {
    throw new Error(`Scryfall did not return a numeric defense value for Battle ${scryfallId}.`);
  }
  await upsertCardMetadata({ ...refreshed, scryfallId, metadataSource: "scryfall" });
  return refreshed.defense;
}

async function hydrateDeckCards(deck) {
  const source = typeof deck.toObject === "function" ? deck.toObject() : deck;
  const entries = (source.cards || []).map(card => ({
    scryfallId: card.scryfallId,
    quantity: card.quantity,
    isCommander: Boolean(card.isCommander)
  }));
  const ids = [...new Set(entries.map(card => card.scryfallId).filter(Boolean))];
  const storedCards = ids.length ? await Card.find({ scryfallId: { $in: ids } }).lean() : [];
  const cardsById = new Map(storedCards.map(card => [card.scryfallId, card]));
  for (const card of storedCards) {
    if (/\bBattle\b/i.test(card.typeLine || "") && !/^\d+$/.test(String(card.defense ?? ""))) {
      const defense = await fetchBattleDefense(card.scryfallId);
      cardsById.set(card.scryfallId, { ...card, defense });
    }
  }

  return {
    ...source,
    cards: entries.map(entry => ({
      ...publicCardMetadata(cardsById.get(entry.scryfallId)),
      ...entry
    }))
  };
}

module.exports = {
  hydrateDeckCards,
  insertMissingCardMetadata,
  normalizeCardMetadata,
  upsertCardMetadata
};
