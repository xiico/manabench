const express = require("express");
const { normalizeScryfallCard } = require("../scryfallCard");

const router = express.Router();
const scryfallUrl = "https://api.scryfall.com/cards/search";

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

module.exports = router;
