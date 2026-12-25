const mongoose = require("mongoose");

const deckCardSchema = new mongoose.Schema(
  {
    scryfallId: { type: String, required: true },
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
    colors: { type: [String], default: [] },
    colorIdentity: { type: [String], default: [] },
    metadataSource: { type: String, default: "" },
    oracleText: { type: String, default: "" },
    faces: {
      type: [
        new mongoose.Schema(
          {
            name: { type: String, required: true, maxlength: 120 },
            manaCost: { type: String, default: "", maxlength: 120 },
            typeLine: { type: String, default: "", maxlength: 160 },
            oracleText: { type: String, default: "" },
            imageUrl: { type: String, default: "" },
            power: { type: String, default: null, maxlength: 20 },
            toughness: { type: String, default: null, maxlength: 20 },
            loyalty: { type: String, default: null, maxlength: 20 },
            colors: { type: [String], default: [] }
          },
          { _id: false }
        )
      ],
      default: []
    },
    isCommander: { type: Boolean, default: false },
    quantity: { type: Number, required: true, min: 1, max: 99 }
  },
  { _id: false }
);

const deckSchema = new mongoose.Schema(
  {
    ownerId: { type: String, required: true, maxlength: 64, index: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    status: { type: String, enum: ["public", "private", "draft"], default: "draft", index: true },
    cards: { type: [deckCardSchema], default: [] }
  },
  { timestamps: true }
);

module.exports = mongoose.model("Deck", deckSchema);
