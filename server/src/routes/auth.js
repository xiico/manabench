const bcrypt = require("bcryptjs");
const express = require("express");
const jwt = require("jsonwebtoken");
const Deck = require("../models/Deck");
const User = require("../models/User");
const { jwtSecret, requireAuth } = require("../middleware/requireAuth");

const router = express.Router();
const usernamePattern = /^[a-zA-Z0-9_]{3,24}$/;
const legacyPlayerIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createSession(user) {
  const id = user._id.toString();
  return {
    token: jwt.sign({ sub: id }, jwtSecret, { expiresIn: "7d" }),
    user: { id, username: user.username }
  };
}

async function claimLegacyDecks(user, legacyPlayerId) {
  if (!legacyPlayerIdPattern.test(legacyPlayerId || "")) return;
  await Deck.updateMany(
    { ownerId: legacyPlayerId },
    { $set: { ownerId: user._id.toString() } }
  );
}

router.post("/register", async (req, res, next) => {
  const username = typeof req.body.username === "string" ? req.body.username.trim() : "";
  const password = typeof req.body.password === "string" ? req.body.password : "";

  if (!usernamePattern.test(username)) {
    return res.status(400).json({
      error: "Username must be 3–24 characters and use only letters, numbers, or underscores."
    });
  }
  if (password.length < 8 || Buffer.byteLength(password, "utf8") > 72) {
    return res.status(400).json({ error: "Password must be at least 8 characters and no more than 72 bytes." });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({ username: username.toLowerCase(), passwordHash });
    await claimLegacyDecks(user, req.body.legacyPlayerId);
    return res.status(201).json(createSession(user));
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ error: "That username is already taken." });
    }
    return next(error);
  }
});

router.post("/login", async (req, res, next) => {
  const username = typeof req.body.username === "string" ? req.body.username.trim().toLowerCase() : "";
  const password = typeof req.body.password === "string" ? req.body.password : "";
  if (!username || !password) {
    return res.status(400).json({ error: "Enter your username and password." });
  }

  try {
    const user = await User.findOne({ username });
    const passwordMatches = user ? await bcrypt.compare(password, user.passwordHash) : false;
    if (!passwordMatches) {
      return res.status(401).json({ error: "Username or password is incorrect." });
    }
    await claimLegacyDecks(user, req.body.legacyPlayerId);
    return res.json(createSession(user));
  } catch (error) {
    return next(error);
  }
});

router.get("/me", requireAuth, async (req, res, next) => {
  try {
    const user = await User.findById(req.userId).select("username").lean();
    if (!user) return res.status(401).json({ error: "Your account no longer exists. Please sign in again." });
    return res.json({ id: req.userId, username: user.username });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
