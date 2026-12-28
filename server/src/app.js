const path = require("path");
const express = require("express");
const authRouter = require("./routes/auth");
const cardsRouter = require("./routes/cards");
const decksRouter = require("./routes/decks");
const playersRouter = require("./routes/players");
const sharedDecksRouter = require("./routes/sharedDecks");
const { requireAuth } = require("./middleware/requireAuth");
const { logError } = require("./logger");

const app = express();
const clientDist = path.resolve(__dirname, "../../client/dist");

if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);

app.use(express.json({ limit: "100kb" }));
app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
app.use("/api/auth", authRouter);
app.use("/api/cards", cardsRouter);
app.use("/api/shared/decks", sharedDecksRouter);
app.use("/api/decks", requireAuth, decksRouter);
app.use("/api/players", requireAuth, playersRouter);

if (process.env.NODE_ENV === "production") {
  app.use(express.static(clientDist));
  app.get("*", (_req, res) => res.sendFile(path.join(clientDist, "index.html")));
}

app.use((error, req, res, _next) => {
  if (error.name === "ValidationError" || error.name === "CastError" || error instanceof SyntaxError) {
    return res.status(400).json({ error: "The submitted data is invalid." });
  }
  logError("http.unhandled_error", error, { method: req.method, path: req.path });
  return res.status(500).json({ error: "An unexpected server error occurred." });
});

module.exports = app;
