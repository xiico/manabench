const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { normalizeScryfallCard } = require("../scryfallCard");

const router = express.Router();
const scryfallUrl = "https://api.scryfall.com/cards/search";
const importRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.set("Retry-After", "60");
    return res.status(429).json({ error: "Too many imports. Try again in a minute." });
  }
});

router.get("/search", async (req, res, next) => {
  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (!query || query.length > 200) {
    return res.status(400).json({ error: "Enter a search query of up to 200 characters." });
  }

  const url = new URL(scryfallUrl);
  url.searchParams.set("q", query);
  url.searchParams.set("unique", "cards");
  url.searchParams.set("order", "name");

  try {
    const response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "ManaBench/1.0"
      },
      signal: AbortSignal.timeout(10000)
    });
    const payload = await response.json();

    if (response.status === 404) {
      return res.json({ data: [], has_more: false });
    }
    if (!response.ok) {
      return res.status(response.status === 429 ? 429 : 502).json({
        error: payload.details || "Scryfall is temporarily unavailable."
      });
    }

    const data = (payload.data || []).slice(0, 20).map(normalizeScryfallCard);

    return res.json({ data, has_more: Boolean(payload.has_more) });
  } catch (error) {
    return next(error);
  }
});

router.post("/collection", importRateLimit, async (req, res, next) => {
  const names = req.body?.names;
  if (
    !Array.isArray(names) ||
    names.length < 1 ||
    names.length > 250 ||
    names.some(name => typeof name !== "string" || !name.trim() || name.length > 120)
  ) {
    return res.status(400).json({ error: "Import between 1 and 250 valid card names." });
  }

  const data = [];
  const notFound = [];
  try {
    for (let index = 0; index < names.length; index += 75) {
      const identifiers = names.slice(index, index + 75).map(name => ({ name: name.trim() }));
      let response;
      let payload;
      try {
        response = await fetch("https://api.scryfall.com/cards/collection", {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "User-Agent": "ManaBench/1.0"
          },
          body: JSON.stringify({ identifiers }),
          signal: AbortSignal.timeout(10000)
        });
        payload = await response.json();
      } catch {
        return res.status(502).json({ error: "Scryfall is temporarily unavailable. Try again shortly." });
      }

      if (!response.ok) {
        return res.status(response.status === 429 ? 429 : 502).json({
          error: payload.details || "Scryfall is temporarily unavailable."
        });
      }

      data.push(...(payload.data || []).map(normalizeScryfallCard));
      notFound.push(...(payload.not_found || []));
    }

    return res.json({ data, not_found: notFound });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
