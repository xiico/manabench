const INCOMPATIBLE_FORMAT_MESSAGE = "This decklist format isn't compatible. Use one card per line as \"Card Name, count\", \"count Card Name\", or \"count Card Name (SET) collector-number\".";

function detectLineFormat(line) {
  if (/^.+,\s*\d+$/.test(line)) return "name-count";
  if (/^\d+\s+.+$/.test(line)) return "count-name";
  return null;
}

export function parseImportText(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error("Paste at least one card name and count.");
  if (lines.length > 250) throw new Error("Import up to 250 card names at a time.");

  const format = detectLineFormat(lines[0]);
  if (!format || lines.some(line => detectLineFormat(line) !== format)) {
    throw new Error(INCOMPATIBLE_FORMAT_MESSAGE);
  }

  const entries = new Map();
  for (const [index, line] of lines.entries()) {
    const match = format === "name-count"
      ? line.match(/^(.+),\s*(\d+)$/)
      : line.match(/^(\d+)\s+(.+?)\s+\(([a-z\d]{2,8})\)\s+(\S+)$/i) ||
        line.match(/^(\d+)\s+(.+)$/);
    const name = (format === "name-count" ? match[1] : match[2]).trim();
    const count = Number(format === "name-count" ? match[2] : match[1]);
    const set = format === "count-name" && match[3] ? match[3].toLocaleLowerCase() : undefined;
    const collectorNumber = set ? match[4] : undefined;
    if (!name || name.length > 120) {
      throw new Error(`Line ${index + 1}: enter a card name of 1 to 120 characters.`);
    }
    if (count < 1 || count > 99) {
      throw new Error(`Line ${index + 1}: count must be between 1 and 99.`);
    }

    const key = `${name.toLocaleLowerCase()}|${set || ""}|${collectorNumber || ""}`;
    const entry = entries.get(key);
    if (entry && entry.quantity + count > 99) {
      throw new Error(`Line ${index + 1}: total copies of ${name} cannot exceed 99.`);
    }
    entries.set(key, {
      name: entry?.name || name,
      ...(set ? { set, collectorNumber } : {}),
      quantity: (entry?.quantity || 0) + count
    });
  }
  return [...entries.values()];
}

export function matchImportedCard(nameOrEntry, cards) {
  const entry = typeof nameOrEntry === "string" ? { name: nameOrEntry } : nameOrEntry;
  if (entry.set && entry.collectorNumber) {
    return cards.find(card =>
      card.set?.toLocaleLowerCase() === entry.set.toLocaleLowerCase() &&
      card.collectorNumber === entry.collectorNumber
    ) || null;
  }

  const name = entry.name;
  const normalizedName = name.toLocaleLowerCase();
  const exactMatch = cards.find(card => card.name.toLocaleLowerCase() === normalizedName);
  if (exactMatch) return exactMatch;

  const faceMatches = cards.filter(card =>
    card.faces?.some(face => face.name.toLocaleLowerCase() === normalizedName)
  );
  const uniqueMatches = [...new Map(faceMatches.map(card => [card.id, card])).values()];
  return uniqueMatches.length === 1 ? uniqueMatches[0] : null;
}
