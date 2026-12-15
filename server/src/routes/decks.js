const express = require("express");
const Deck = require("../models/Deck");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const decks = await Deck.find({ ownerId: req.userId })
      .select("name updatedAt")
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
      cards: req.body.cards
    });
    return res.status(201).json(deck);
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
      { name: req.body.name, cards: req.body.cards },
      { new: true, runValidators: true }
    );
    if (!deck) return res.status(404).json({ error: "Deck not found." });
    return res.json(deck);
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
