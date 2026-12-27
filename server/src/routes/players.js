const express = require("express");
const mongoose = require("mongoose");
const Deck = require("../models/Deck");
const User = require("../models/User");
const { hydrateDeckCards } = require("../deckCards");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const players = await User.find({ _id: { $ne: req.userId } })
      .select("username")
      .sort({ username: 1 })
      .lean();
    return res.json(players.map(({ _id, username }) => ({ id: _id.toString(), username })));
  } catch (error) {
    return next(error);
  }
});

router.get("/recent", async (req, res, next) => {
  try {
    const user = await User.findById(req.userId).select("recentOpponents").lean();
    if (!user?.recentOpponents?.length) return res.json([]);
    const players = await User.find({ _id: { $in: user.recentOpponents } })
      .select("username")
      .sort({ username: 1 })
      .lean();
    return res.json(players.map(({ _id, username }) => ({ id: _id.toString(), username })));
  } catch (error) {
    return next(error);
  }
});

router.get("/decks", async (req, res, next) => {
  try {
    const players = await User.find({ _id: { $ne: req.userId } })
      .select("username")
      .lean();
    if (!players.length) return res.json([]);

    const usernameById = new Map(players.map(({ _id, username }) => [_id.toString(), username]));
    const decks = await Deck.find({ ownerId: { $in: [...usernameById.keys()] } })
      .select("name ownerId updatedAt cards.isCommander")
      .sort({ updatedAt: -1 })
      .lean();

    return res.json(decks.map(({ _id, name, ownerId, updatedAt, cards = [] }) => ({
      id: _id.toString(),
      name,
      ownerId,
      ownerUsername: usernameById.get(ownerId),
      updatedAt,
      hasCommander: cards.some((card) => card.isCommander)
    })));
  } catch (error) {
    return next(error);
  }
});

router.get("/:playerId/decks", async (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.playerId)) {
    return res.status(404).json({ error: "Player not found." });
  }

  try {
    const player = await User.findById(req.params.playerId).select("_id").lean();
    if (!player) return res.status(404).json({ error: "Player not found." });

    const decks = await Deck.find({ ownerId: player._id.toString() })
      .select("name updatedAt")
      .sort({ updatedAt: -1 })
      .lean();
    return res.json(decks.map(({ _id, name, updatedAt }) => ({ id: _id.toString(), name, updatedAt })));
  } catch (error) {
    return next(error);
  }
});

router.get("/:playerId/decks/:deckId", async (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.playerId) || !mongoose.isValidObjectId(req.params.deckId)) {
    return res.status(404).json({ error: "Deck not found." });
  }

  try {
    const deck = await Deck.findOne({
      _id: req.params.deckId,
      ownerId: req.params.playerId
    }).select("name cards.scryfallId cards.quantity cards.isCommander").lean();
    if (!deck) return res.status(404).json({ error: "Deck not found." });
    const hydratedDeck = await hydrateDeckCards(deck);
    return res.json({ id: deck._id.toString(), name: deck.name, cards: hydratedDeck.cards });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
