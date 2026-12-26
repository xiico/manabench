function normalizeScryfallCard(card) {
  const faces = (card.card_faces || []).map(face => ({
    name: face.name,
    manaCost: face.mana_cost || "",
    typeLine: face.type_line || "",
    oracleText: face.oracle_text || "",
    imageUrl: face.image_uris?.normal || "",
    power: face.power ?? null,
    toughness: face.toughness ?? null,
    loyalty: face.loyalty ?? null,
    defense: face.defense ?? null,
    colors: face.colors || []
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
    keywords: card.keywords || [],
    rarity: card.rarity || "",
    set: card.set || "",
    setName: card.set_name || "",
    collectorNumber: card.collector_number || "",
    producedMana: card.produced_mana || [],
    type_line: card.type_line || "",
    power: card.power ?? card.card_faces?.[0]?.power ?? null,
    toughness: card.toughness ?? card.card_faces?.[0]?.toughness ?? null,
    loyalty: card.loyalty ?? card.card_faces?.[0]?.loyalty ?? null,
    defense: card.defense ?? card.card_faces?.[0]?.defense ?? null,
    oracleText: card.oracle_text || faces.map(face => face.oracleText).filter(Boolean).join("\n\n"),
    faces,
    imageUrl: card.image_uris?.normal || faces[0]?.imageUrl || ""
  };
}

module.exports = { normalizeScryfallCard };
