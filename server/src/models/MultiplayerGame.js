const mongoose = require("mongoose");

const multiplayerGameSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true },
    gameId: { type: String },
    format: { type: String, required: true, enum: ["constructed", "commander"] },
    status: { type: String, required: true, enum: ["ready"] },
    players: { type: mongoose.Schema.Types.Mixed, required: true },
    gameState: { type: mongoose.Schema.Types.Mixed, required: true },
    gameHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
    pendingUndo: { type: mongoose.Schema.Types.Mixed, default: null },
    revision: { type: Number, required: true },
    lastActivity: { type: Date, required: true, index: true }
  },
  { timestamps: true }
);

module.exports = mongoose.model("MultiplayerGame", multiplayerGameSchema);
