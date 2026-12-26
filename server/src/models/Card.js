const mongoose = require("mongoose");

const cardFaceSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, maxlength: 120 },
    manaCost: { type: String, default: "", maxlength: 120 },
    typeLine: { type: String, default: "", maxlength: 160 },
    oracleText: { type: String, default: "" },
    imageUrl: { type: String, default: "" },
    power: { type: String, default: null, maxlength: 20 },
    toughness: { type: String, default: null, maxlength: 20 },
    loyalty: { type: String, default: null, maxlength: 20 },
    defense: { type: String, default: null, maxlength: 20 },
    colors: { type: [String], default: [] }
  },
  { _id: false }
);

const cardSchema = new mongoose.Schema(
  {
    scryfallId: { type: String, required: true, unique: true },
    name: { type: String, required: true, maxlength: 120 },
    imageUrl: { type: String, default: "" },
    typeLine: { type: String, default: "", maxlength: 160 },
    manaCost: { type: String, default: "", maxlength: 120 },
    manaValue: { type: Number, default: null, min: 0 },
    keywords: { type: [String], default: [] },
    rarity: { type: String, default: "", maxlength: 32 },
    set: { type: String, default: "", maxlength: 16 },
    setName: { type: String, default: "", maxlength: 120 },
    producedMana: { type: [String], default: [] },
    power: { type: String, default: null, maxlength: 20 },
    toughness: { type: String, default: null, maxlength: 20 },
    loyalty: { type: String, default: null, maxlength: 20 },
    defense: { type: String, default: null, maxlength: 20 },
    colors: { type: [String], default: [] },
    colorIdentity: { type: [String], default: [] },
    metadataSource: { type: String, default: "" },
    oracleText: { type: String, default: "" },
    faces: { type: [cardFaceSchema], default: [] },
    rulesExplanation: { type: String, default: "" },
    rulesExplanationCacheKey: { type: String, default: "" }
  },
  { timestamps: true }
);

module.exports = mongoose.model("Card", cardSchema);
