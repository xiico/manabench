export function isLegendaryCreature(typeLine) {
  return /\bLegendary\b/i.test(typeLine) && /\bCreature\b/i.test(typeLine);
}

export function toggleCommanderSelection(cards, card) {
  if (!isLegendaryCreature(card.typeLine)) return;
  if (!card.isCommander && cards.filter(deckCard => deckCard.isCommander).length >= 2) return;
  card.isCommander = !card.isCommander;
}

export function normalizeCommanderSelection(cards) {
  let commanderCount = 0;
  return cards.map(card => {
    const isCommander = Boolean(
      card.isCommander && isLegendaryCreature(card.typeLine) && commanderCount < 2
    );
    if (isCommander) commanderCount += 1;
    return { ...card, isCommander };
  });
}
