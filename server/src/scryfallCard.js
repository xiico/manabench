function normalizeScryfallCard(card) {
  const faces = (card.card_faces || []).map(face => ({
    name: face.name,
    typeLine: face.type_line || "",
    oracleText: face.oracle_text || "",
    imageUrl: face.image_uris?.normal || "",
    power: face.power ?? null,
    toughness: face.toughness ?? null
  }));

  return {
    id: card.id,
    name: card.name,
    mana_cost: card.mana_cost || card.card_faces?.[0]?.mana_cost || "",
    mana_value: Number.isFinite(card.mana_value)
      ? card.mana_value
      : Number.isFinite(card.cmc) ? card.cmc : null,
    colors: card.colors || card.card_faces?.flatMap(face => face.colors || []) || [],
    color_identity: card.color_identity || [],
    type_line: card.type_line || "",
    power: card.power ?? card.card_faces?.[0]?.power ?? null,
    toughness: card.toughness ?? card.card_faces?.[0]?.toughness ?? null,
    oracleText: card.oracle_text || faces.map(face => face.oracleText).filter(Boolean).join("\n\n"),
    faces,
    imageUrl: card.image_uris?.normal || faces[0]?.imageUrl || ""
  };
}

module.exports = { normalizeScryfallCard };
