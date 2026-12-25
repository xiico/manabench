const express = require("express");
const mongoose = require("mongoose");
const Deck = require("../models/Deck");
const User = require("../models/User");
const { normalizeScryfallCard } = require("../scryfallCard");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const decks = await Deck.find({ ownerId: req.userId })
      .select("name status updatedAt")
      .sort({ updatedAt: -1 })
      .lean();
    return res.json(decks);
  } catch (error) {
    return next(error);
  }
});

router.post("/", async (req, res, next) => {
  try {
    const deck = await Deck.create({
      ownerId: req.userId,
      name: req.body.name,
      status: req.body.status,
      cards: req.body.cards
    });
    return res.status(201).json(deck);
  } catch (error) {
    return next(error);
  }
});

router.get("/search", async (req, res, next) => {
  try {
    const query = {
      status: "public",
      ...(req.query.name ? { name: { $regex: req.query.name, $options: "i" } } : {})
    };
    const decks = await Deck.find(query)
      .select("_id name ownerId updatedAt cards.name cards.imageUrl cards.isCommander")
      .sort({ updatedAt: -1 })
      .limit(50)
      .lean();

    const userIds = [...new Set(decks.map(d => d.ownerId))];
    const users = await User.find({ _id: { $in: userIds } })
      .select("_id username")
      .lean();
    const usernameMap = Object.fromEntries(users.map(u => [u._id.toString(), u.username]));

    const results = decks.map(deck => {
      const previewCard = deck.cards.find(card => card.isCommander && card.imageUrl) ||
        deck.cards.find(card => card.imageUrl) || deck.cards[0];
      return {
        id: deck._id.toString(),
        name: deck.name,
        owner: usernameMap[deck.ownerId] || "Unknown",
        ownerId: deck.ownerId,
        updatedAt: deck.updatedAt,
        previewCard: previewCard ? { name: previewCard.name, imageUrl: previewCard.imageUrl } : null
      };
    });

    return res.json(results);
  } catch (error) {
    return next(error);
  }
});

router.post("/:id/copy", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: "Deck not found." });
    }

    const originalDeck = await Deck.findById(req.params.id).lean();
    if (!originalDeck) return res.status(404).json({ error: "Deck not found." });

    const copiedDeck = await Deck.create({
      ownerId: req.userId,
      name: `${originalDeck.name} (copy)`,
      status: "draft",
      cards: originalDeck.cards
    });

    return res.status(201).json(copiedDeck);
  } catch (error) {
    return next(error);
  }
});

router.post("/:id/cards/:scryfallId/refresh", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: "Deck not found." });
    }
    const deck = await Deck.findOne({ _id: req.params.id, ownerId: req.userId });
    if (!deck) return res.status(404).json({ error: "Deck not found." });

    const card = deck.cards.find(item => item.scryfallId === req.params.scryfallId);
    if (!card) return res.status(404).json({ error: "Card not found in this deck." });

    let response;
    let payload;
    try {
      response = await fetch(`https://api.scryfall.com/cards/${encodeURIComponent(card.scryfallId)}`, {
        headers: { Accept: "application/json", "User-Agent": "ManaBench/1.0" },
        signal: AbortSignal.timeout(10000)
      });
      payload = await response.json();
    } catch {
      return res.status(502).json({ error: "Scryfall is temporarily unavailable. Try again shortly." });
    }

    if (!response.ok) {
      return res.status(response.status === 404 ? 404 : response.status === 429 ? 429 : 502).json({
        error: payload.details || "Scryfall is temporarily unavailable."
      });
    }

    const refreshed = normalizeScryfallCard(payload);
    card.name = refreshed.name;
    card.imageUrl = refreshed.imageUrl || card.imageUrl;
    card.typeLine = refreshed.type_line;
    card.manaCost = refreshed.mana_cost;
    card.manaValue = refreshed.mana_value;
    card.keywords = refreshed.keywords;
    card.rarity = refreshed.rarity;
    card.set = refreshed.set;
    card.setName = refreshed.setName;
    card.producedMana = refreshed.producedMana;
    card.power = refreshed.power;
    card.toughness = refreshed.toughness;
    card.loyalty = refreshed.loyalty;
    card.colors = refreshed.colors;
    card.colorIdentity = refreshed.color_identity;
    card.oracleText = refreshed.oracleText;
    card.faces = refreshed.faces;
    card.metadataSource = "scryfall";
    await deck.save();
    return res.json(card);
  } catch (error) {
    return next(error);
  }
});

router.get("/:id/cards/:scryfallId/prints", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: "Deck not found." });
    }
    const deck = await Deck.findOne({ _id: req.params.id, ownerId: req.userId }).lean();
    if (!deck) return res.status(404).json({ error: "Deck not found." });
    if (!deck.cards.some(card => card.scryfallId === req.params.scryfallId)) {
      return res.status(404).json({ error: "Card not found in this deck." });
    }

    let cardResponse;
    let cardPayload;
    let printsResponse;
    let printsPayload;
    try {
      cardResponse = await fetch(`https://api.scryfall.com/cards/${encodeURIComponent(req.params.scryfallId)}`, {
        headers: { Accept: "application/json", "User-Agent": "ManaBench/1.0" },
        signal: AbortSignal.timeout(10000)
      });
      cardPayload = await cardResponse.json();
    } catch {
      return res.status(502).json({ error: "Scryfall is temporarily unavailable. Try again shortly." });
    }

    if (!cardResponse.ok) {
      return res.status(cardResponse.status === 404 ? 404 : cardResponse.status === 429 ? 429 : 502).json({
        error: cardPayload.details || "Scryfall is temporarily unavailable."
      });
    }

    if (!cardPayload.oracle_id) return res.json([]);

    const printsUrl = new URL("https://api.scryfall.com/cards/search");
    printsUrl.searchParams.set("q", `oracleid:${cardPayload.oracle_id}`);
    printsUrl.searchParams.set("unique", "prints");
    printsUrl.searchParams.set("order", "released");

    try {
      printsResponse = await fetch(printsUrl, {
        headers: { Accept: "application/json", "User-Agent": "ManaBench/1.0" },
        signal: AbortSignal.timeout(10000)
      });
      printsPayload = await printsResponse.json();
    } catch {
      return res.status(502).json({ error: "Scryfall is temporarily unavailable. Try again shortly." });
    }

    if (printsResponse.status === 404) return res.json([]);
    if (!printsResponse.ok) {
      return res.status(printsResponse.status === 429 ? 429 : 502).json({
        error: printsPayload.details || "Scryfall is temporarily unavailable."
      });
    }

    return res.json((printsPayload.data || []).map(card => ({
      ...normalizeScryfallCard(card),
      set: card.set,
      setName: card.set_name,
      collectorNumber: card.collector_number,
      releasedAt: card.released_at,
      language: card.lang
    })));
  } catch (error) {
    return next(error);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const deck = await Deck.findOne({ _id: req.params.id, ownerId: req.userId });
    if (!deck) return res.status(404).json({ error: "Deck not found." });
    return res.json(deck);
  } catch (error) {
    return next(error);
  }
});

router.put("/:id", async (req, res, next) => {
  try {
    const deck = await Deck.findOneAndUpdate(
      { _id: req.params.id, ownerId: req.userId },
      { name: req.body.name, status: req.body.status, cards: req.body.cards },
      { returnDocument: "after", runValidators: true }
    );
    if (!deck) return res.status(404).json({ error: "Deck not found." });
    return res.json(deck);
  } catch (error) {
    return next(error);
  }
});

router.delete("/:id", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: "Deck not found." });
    }

    const deck = await Deck.findOneAndDelete({ _id: req.params.id, ownerId: req.userId });
    if (!deck) return res.status(404).json({ error: "Deck not found." });
    return res.json({ deleted: true });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
