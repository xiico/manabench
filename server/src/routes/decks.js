const express = require("express");
const mongoose = require("mongoose");
const Deck = require("../models/Deck");
const DeckGameResult = require("../models/DeckGameResult");
const Card = require("../models/Card");
const User = require("../models/User");
const { normalizeScryfallCard } = require("../scryfallCard");
const { hydrateDeckCards, insertMissingCardMetadata, upsertCardMetadata } = require("../deckCards");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const decks = await Deck.find({ ownerId: req.userId })
      .select("name status updatedAt cards.isCommander")
      .sort({ updatedAt: -1 })
      .lean();
    const deckIds = decks.map((deck) => deck._id.toString());
    const records = deckIds.length ? await DeckGameResult.aggregate([
      { $match: { ownerId: req.userId, deckId: { $in: deckIds } } },
      {
        $group: {
          _id: "$deckId",
          wins: { $sum: { $cond: [{ $eq: ["$outcome", "win"] }, 1, 0] } },
          losses: { $sum: { $cond: [{ $eq: ["$outcome", "loss"] }, 1, 0] } },
          draws: { $sum: { $cond: [{ $eq: ["$outcome", "draw"] }, 1, 0] } }
        }
      }
    ]) : [];
    const recordByDeck = new Map(records.map((record) => [record._id, record]));
    return res.json(decks.map(({ cards = [], ...deck }) => {
      const totals = recordByDeck.get(deck._id.toString()) || { wins: 0, losses: 0, draws: 0 };
      const games = totals.wins + totals.losses + totals.draws;
      return {
        ...deck,
        hasCommander: cards.some((card) => card.isCommander),
        record: {
          wins: totals.wins,
          losses: totals.losses,
          draws: totals.draws,
          games,
          winRate: games ? totals.wins / games : null
        }
      };
    }));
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
    return res.status(201).json(await hydrateDeckCards(deck));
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
      .select("_id name ownerId updatedAt cards.scryfallId cards.isCommander")
      .sort({ updatedAt: -1 })
      .limit(50)
      .lean();

    const scryfallIds = [...new Set(decks.flatMap(deck => (deck.cards || []).map(card => card.scryfallId)).filter(Boolean))];
    const cards = scryfallIds.length
      ? await Card.find({ scryfallId: { $in: scryfallIds } }).select("scryfallId name imageUrl").lean()
      : [];
    const cardByScryfallId = new Map(cards.map(card => [card.scryfallId, card]));

    const userIds = [...new Set(decks.map(d => d.ownerId))];
    const users = await User.find({ _id: { $in: userIds } })
      .select("_id username")
      .lean();
    const usernameMap = Object.fromEntries(users.map(u => [u._id.toString(), u.username]));

    const results = decks.map(deck => {
      const entries = deck.cards || [];
      const previewEntry = entries.find(card => card.isCommander && cardByScryfallId.get(card.scryfallId)?.imageUrl) ||
        entries.find(card => cardByScryfallId.get(card.scryfallId)?.imageUrl) ||
        entries.find(card => cardByScryfallId.has(card.scryfallId));
      const previewCard = previewEntry ? cardByScryfallId.get(previewEntry.scryfallId) : null;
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

    return res.status(201).json(await hydrateDeckCards(copiedDeck));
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
    await upsertCardMetadata({
      ...refreshed,
      scryfallId: card.scryfallId,
      metadataSource: "scryfall"
    });
    const hydrated = await hydrateDeckCards({ cards: [card] });
    return res.json(hydrated.cards[0]);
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

    const prints = (printsPayload.data || []).map(card => ({
      ...normalizeScryfallCard(card),
      set: card.set,
      setName: card.set_name,
      collectorNumber: card.collector_number,
      releasedAt: card.released_at,
      language: card.lang
    }));
    await insertMissingCardMetadata(prints.map(card => ({ ...card, scryfallId: card.id })));
    return res.json(prints);
  } catch (error) {
    return next(error);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const deck = await Deck.findOne({ _id: req.params.id, ownerId: req.userId });
    if (!deck) return res.status(404).json({ error: "Deck not found." });
    return res.json(await hydrateDeckCards(deck));
  } catch (error) {
    return next(error);
  }
});

router.put("/:id", async (req, res, next) => {
  try {
    const existingDeck = await Deck.findOne({ _id: req.params.id, ownerId: req.userId }).select("_id").lean();
    if (!existingDeck) return res.status(404).json({ error: "Deck not found." });
    const deck = await Deck.findOneAndUpdate(
      { _id: req.params.id, ownerId: req.userId },
      { name: req.body.name, status: req.body.status, cards: req.body.cards },
      { returnDocument: "after", runValidators: true }
    );
    if (!deck) return res.status(404).json({ error: "Deck not found." });
    return res.json(await hydrateDeckCards(deck));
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
