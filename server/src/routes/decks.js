const express = require("express");
const mongoose = require("mongoose");
const Deck = require("../models/Deck");
const User = require("../models/User");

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

router.get("/search", async (req, res, next) => {
  try {
    const query = req.query.name ? { name: { $regex: req.query.name, $options: "i" } } : {};
    const decks = await Deck.find(query)
      .select("_id name ownerId updatedAt")
      .sort({ updatedAt: -1 })
      .limit(50)
      .lean();

    const userIds = [...new Set(decks.map(d => d.ownerId))];
    const users = await User.find({ _id: { $in: userIds } })
      .select("_id username")
      .lean();
    const usernameMap = Object.fromEntries(users.map(u => [u._id.toString(), u.username]));

    const results = decks.map(deck => ({
      id: deck._id.toString(),
      name: deck.name,
      owner: usernameMap[deck.ownerId] || "Unknown",
      ownerId: deck.ownerId,
      updatedAt: deck.updatedAt
    }));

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
      cards: originalDeck.cards
    });

    return res.status(201).json(copiedDeck);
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
