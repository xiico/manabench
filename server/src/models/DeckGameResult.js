const mongoose = require("mongoose");

const deckGameResultSchema = new mongoose.Schema(
  {
    gameId: { type: String, required: true },
    roomCode: { type: String, required: true, maxlength: 8 },
    deckId: { type: String, required: true },
    ownerId: { type: String, required: true },
    outcome: { type: String, required: true, enum: ["win", "loss", "draw"] }
  },
  { timestamps: true }
);

deckGameResultSchema.index({ gameId: 1, deckId: 1 }, { unique: true });

module.exports = mongoose.model("DeckGameResult", deckGameResultSchema);
