const express = require("express");
const mongoose = require("mongoose");
const Deck = require("../models/Deck");
const User = require("../models/User");
const { hydrateDeckCards } = require("../deckCards");
const { optionalAuth } = require("../middleware/requireAuth");

const router = express.Router();

router.get("/:id", optionalAuth, async (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ error: "Deck not found." });
  }

  try {
    const deck = await Deck.findById(req.params.id).lean();
    if (!deck) return res.status(404).json({ error: "Deck not found." });

    const owner = await User.findById(deck.ownerId).select("username").lean();
    const hydratedDeck = await hydrateDeckCards(deck);
    return res.json({
      id: deck._id.toString(),
      name: deck.name,
      status: deck.status || "draft",
      owner: owner?.username || "Unknown",
      isOwner: req.userId === deck.ownerId,
      updatedAt: deck.updatedAt,
      cards: hydratedDeck.cards
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
