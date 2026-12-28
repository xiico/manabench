<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { io } from "socket.io-client";
import { explainCardRules, getOpponentDecks, getPlayerDeck, getRecentPlayers, searchCards } from "./api";
import { passTurnFlowPriority } from "./turnFlow";

const props = defineProps({
  deck: { type: Object, required: true },
  localDecks: { type: Array, default: () => [] },
  localPlayer: { type: Object, default: null },
  isAuthenticated: { type: Boolean, default: false }
});

const emit = defineEmits(["exit"]);
const multiplayerMode = ref(false);
const multiplayerSocket = ref(null);
const multiplayerRoom = ref(null);
const liveDialog = ref(null);
const gameResultDialog = ref(null);
const gameResult = ref(null);
const lifeHistoryDialog = ref(null);
const lifeHistory = ref([]);
const cardExplanationDialog = ref(null);
const cardExplanation = ref("");
const cardExplanationError = ref("");
const isExplainingCard = ref(false);
const formattedCardExplanation = computed(() => DOMPurify.sanitize(
  marked.parse(cardExplanation.value, { async: false })
));
const libraryActionDialog = ref(null);
const untapDialog = ref(null);
const untapPromptCards = ref([]);
const selectedUntapCardIds = ref([]);
const librarySearchDialog = ref(null);
const tokenDialog = ref(null);
const pendingLibraryAction = ref(null);
const librarySearchResults = ref([]);
const hoveredCardPreview = ref(null);
const cardPreviewPosition = ref({ x: 0, y: 0, left: false, above: false });
const librarySearchQuery = ref("");
const librarySearchError = ref("");
const libraryLookCount = ref(1);
const tokenSearchQuery = ref("");
const tokenSearchResults = ref([]);
const tokenSearchError = ref("");
const tokenQuantity = ref(1);
const isSearchingTokens = ref(false);
const isCreatingToken = ref(false);
const isLibraryActionBusy = ref(false);
const isLibrarySearchBusy = ref(false);
const canBeginLibraryAction = computed(() => Number.isInteger(libraryLookCount.value) &&
  libraryLookCount.value >= 1 && libraryLookCount.value <= library.value.length);
const liveInviteCode = ref("");
const liveRoomCode = ref("");
const resumableRoom = ref(null);
const liveDeckId = ref("");
const liveFormat = ref("constructed");
const isLiveConnected = ref(false);
const isLiveBusy = ref(false);
const isLiveFlowBusy = ref(false);
const isUndoBusy = ref(false);
const undoActionCount = ref(0);
const liveUndoPreview = ref(null);
const liveUndoPreviewCode = ref("");
const prioritySecondsRemaining = ref(0);
const priorityTimeRemainingMs = ref(0);
const combatError = ref("");
const damageDrafts = ref({});
let liveConnectionPromise = null;
let soloGameBackup = null;
let priorityCountdownInterval = null;
let lifeHistoryTimer = null;
let pendingLifeHistory = null;
let nextLifeHistoryId = 0;
let lastConfirmedLiveLife = null;
let lastConfirmedLiveRoomCode = "";
let trackedCardZones = null;
let liveZoneRoomCode = "";

const zoneDefinitions = [
  { key: "library", label: "Library" },
  { key: "hand", label: "Hand" },
  { key: "battlefield", label: "Battlefield" },
  { key: "stack", label: "Stack" },
  { key: "combat", label: "Combat" },
  { key: "graveyard", label: "Graveyard" },
  { key: "exile", label: "Exile" },
  { key: "command", label: "Command zone" },
  { key: "opponent-hand", label: "Opponent hand" },
  { key: "opponent-command", label: "Opponent command zone" },
  { key: "opponent-battlefield", label: "Opponent battlefield" },
  { key: "opponent-combat", label: "Opponent combat" },
  { key: "opponent-graveyard", label: "Opponent graveyard" },
  { key: "opponent-exile", label: "Opponent exile" }
];

let nextCardId = 0;
let nextCardGroupId = 0;
let nextStackOrder = 0;
const cardCounterTypes = [
  { value: "Power", label: "Power counters" },
  { value: "Toughness", label: "Toughness counters" },
  { value: "Defense", label: "Defense counters" },
  { value: "+1/+1", label: "+1/+1" },
  { value: "-1/-1", label: "-1/-1" },
  { value: "Loyalty", label: "Loyalty counters" },
  { value: "Lore", label: "Lore counters" },
  { value: "Stun", label: "Stun counters" },
  { value: "Keyword", label: "Keyword counter…" },
  { value: "Charge", label: "Charge counters" },
  { value: "Custom", label: "Custom…" }
];
const standardCardCounterTypes = new Set(cardCounterTypes.filter(({ value }) => !["Keyword", "Custom"].includes(value)).map(({ value }) => value));
const turnSteps = [
  { phase: "Beginning", step: "Untap step", hasPriority: false },
  { phase: "Beginning", step: "Upkeep", hasPriority: true },
  { phase: "Beginning", step: "Draw step", hasPriority: true },
  { phase: "Precombat main", step: "Main phase", hasPriority: true },
  { phase: "Combat", step: "Beginning of combat", hasPriority: true },
  { phase: "Combat", step: "Declare attackers", hasPriority: true },
  { phase: "Combat", step: "Declare blockers", hasPriority: true },
  { phase: "Combat", step: "Combat damage", hasPriority: true },
  { phase: "Combat", step: "End of combat", hasPriority: true },
  { phase: "Postcombat main", step: "Main phase", hasPriority: true },
  { phase: "Ending", step: "End step", hasPriority: true },
  { phase: "Ending", step: "Cleanup", hasPriority: false }
];
const localCardDefinitions = new Map();
function createGameCard(card, owner) {
  const gameId = `${card.scryfallId}-${nextCardId++}`;
  localCardDefinitions.set(gameId, card);
  return {
    ...card,
    gameId,
    owner,
    groupId: null,
    groupOrder: null,
    faceIndex: card.faceIndex || 0,
    faceDown: false,
    tapped: false,
    counters: [],
    counterDraft: "+1/+1",
    counterNameDraft: "",
    attackTargetId: null,
    defenderId: null,
    stackTargetId: null,
    blockedAttackerId: null,
    damageAssignment: null,
    markedDamage: 0,
    stackOrder: null
  };
}

function isPlayArea(zone) {
  return ["battlefield", "combat"].includes(zone?.replace(/^opponent-/, ""));
}

function isFaceDownZone(zone) {
  return ["hand", "battlefield", "combat", "exile"].includes(zone?.replace(/^opponent-/, ""));
}

function isConcealedZone(zone) {
  return ["hand", "exile"].includes(zone?.replace(/^opponent-/, ""));
}

function isCombatZone(zone) {
  return ["combat", "opponent-combat"].includes(zone);
}

function isHandZone(zone) {
  return ["hand", "opponent-hand"].includes(zone);
}

function isCommandZone(zone) {
  return ["command", "opponent-command"].includes(zone);
}

function isBattlefieldZone(zone) {
  return ["battlefield", "opponent-battlefield"].includes(zone);
}

function isBattleCard(card) {
  return /\bBattle\b/i.test(card.typeLine || "");
}

function isCreatureCard(card) {
  return /\bCreature\b/i.test(card.typeLine || "");
}

function isSummoningSicknessCounter(counter) {
  const kind = counter.kind || "standard";
  const name = counter.name.toLowerCase();
  return (kind === "custom" && ["sick", "summoning sickness"].includes(name)) ||
    (kind === "keyword" && name === "sick");
}

function addSummoningSicknessCounter(card) {
  if (!card.counters.some(isSummoningSicknessCounter)) {
    card.counters.push({ name: "Sick", kind: "keyword" });
  }
}

function removeSummoningSicknessCounter(card) {
  card.counters = card.counters.filter((counter) => !isSummoningSicknessCounter(counter));
}

function initializeBattleDefense(card) {
  if (!isBattleCard(card) || card.counters.some((counter) => counter.name.toLowerCase() === "defense" &&
    (counter.kind || "standard") === "standard")) return;
  const defense = String(card.defense ?? "");
  if (/^\d+$/.test(defense)) {
    card.counters.push({ name: "Defense", kind: "standard", count: Number(defense) });
  }
}

function isInstantOrSorcery(card) {
  return /\b(?:instant|sorcery)\b/i.test(card.typeLine || "");
}

function isLandCard(card) {
  return /\bLand\b/i.test(card.typeLine || "");
}

function isEnchantment(card) {
  return /\bEnchantment\b/i.test(card.typeLine || "");
}

function hasOracleText(card) {
  return Boolean((displayedFace(card).oracleText || card.oracleText || "").trim());
}

function canMoveCardToZone(card, zone) {
  const destination = zone?.replace(/^opponent-/, "");
  if (isPlayArea(destination) && isInstantOrSorcery(card)) return false;
  if (destination === "battlefield" && isHandZone(card.zone) && !isLandCard(card)) return false;
  if (destination === "combat" && isHandZone(card.zone)) return false;
  if (destination === "stack" && isLandCard(card)) return false;
  return true;
}

function canMoveCardWithoutPriority(card, zone) {
  return zone === "graveyard" && card.zone !== "stack" && card.owner === "local" &&
    canMoveLiveCardsToGraveyard.value;
}

function resetCardForZoneChange(card) {
  card.tapped = false;
  card.counters = [];
  card.faceDown = false;
  card.faceIndex = 0;
  card.attackTargetId = null;
  card.defenderId = null;
  card.stackTargetId = null;
  card.blockedAttackerId = null;
  card.damageAssignment = null;
  card.markedDamage = 0;
}

function moveLocalCardToZone(card, zone, previousZone = card.zone || "library") {
  const samePlayArea = isPlayArea(previousZone) && isPlayArea(zone);
  const changedController = samePlayArea && previousZone.startsWith("opponent-") !== zone.startsWith("opponent-");
  const preserveFaceDown = card.faceDown && isConcealedZone(previousZone) && isConcealedZone(zone);
  const preserveBattleDefender = isBattleCard(card) &&
    ((isHandZone(previousZone) && zone === "stack") || (previousZone === "stack" && zone === "battlefield"))
    ? card.defenderId
    : null;
  if (previousZone !== zone && !samePlayArea) {
    const stackTargetId = previousZone === "stack" && zone === "battlefield" ? card.stackTargetId : null;
    resetCardForZoneChange(card);
    card.defenderId = preserveBattleDefender || null;
    card.stackTargetId = stackTargetId;
    if (preserveFaceDown) card.faceDown = true;
    card.position = null;
  }
  if (zone === "library") delete card.zone;
  else card.zone = zone;
  if (isCreatureCard(card) && isPlayArea(zone) && (!samePlayArea || changedController)) {
    addSummoningSicknessCounter(card);
  }
  if (isPlayArea(zone)) initializeBattleDefense(card);
}

function createDeckState(cards, owner = "local") {
  const commanderZone = owner === "opponent" ? "opponent-command" : "command";
  const commanderCards = [];
  const libraryCards = cards.flatMap((card) =>
    Array.from({ length: card.quantity }, (_, index) => {
      const gameCard = createGameCard(card, owner);
      if (card.isCommander && index === 0) {
        gameCard.zone = commanderZone;
        commanderCards.push(gameCard);
        return null;
      }
      return gameCard;
    }).filter(Boolean)
  );
  return { library: shuffleCards(libraryCards), commanderCards };
}

function deckHasCommander(deck) {
  return Boolean(deck?.hasCommander ?? deck?.cards?.some((card) => card.isCommander));
}

function deckMatchesFormat(deck, selectedFormat) {
  return deckHasCommander(deck) === (selectedFormat === "commander");
}

function groupZoneCards(cards) {
  const entries = [];
  const groupedEntries = new Map();
  for (const card of cards) {
    if (!card.groupId) {
      entries.push({ key: card.gameId, groupId: null, cards: [card], mainCard: card, displayCards: [card] });
      continue;
    }

    let entry = groupedEntries.get(card.groupId);
    if (!entry) {
      entry = { key: card.groupId, groupId: card.groupId, cards: [] };
      groupedEntries.set(card.groupId, entry);
      entries.push(entry);
    }
    entry.cards.push(card);
  }
  for (const entry of entries) {
    if (entry.groupId) {
      entry.cards.sort((first, second) => first.groupOrder - second.groupOrder);
      entry.mainCard = entry.cards[0];
      entry.displayCards = [...entry.cards.slice(1), entry.mainCard];
    }
  }
  return entries;
}

const initialDeckState = createDeckState(props.deck.cards);
const library = ref(initialDeckState.library);
const cardsDrawnThisTurn = ref(0);
const opponentLibrary = ref([]);
const cardsInZones = ref(initialDeckState.commanderCards);
const localDeck = ref(props.deck.id || props.deck.cards.length ? props.deck : null);
const selectedLocalDeckId = ref(props.deck.id || "");
const initialFormat = initialDeckState.commanderCards.length ? "commander" : "constructed";
const life = ref(initialFormat === "commander" ? 40 : 20);
const opponentLife = ref(initialFormat === "commander" ? 40 : 20);
const poison = ref(0);
const opponentPoison = ref(0);
const commanderTax = ref(0);
const opponentCommanderTax = ref(0);
const localFlow = ref({ activePlayerId: "local", priorityPlayerId: null, turnNumber: 1, stepIndex: 0 });
const openingHandDrawn = ref(false);
const mulliganCount = ref(0);
const openingHandKept = ref(false);
const openingHandActionBusy = ref(false);
const draggedCardId = ref(null);
const draggedCardElement = ref(null);
const draggedCardOffset = ref(null);
const battlefieldPointerDrag = ref(null);
const suppressedCardClick = ref(null);
const newlyPlacedCardIds = ref(new Set());
const groupSelection = ref(null);
const focusedCard = ref(null);
const pinnedCardId = ref(null);
const recentPlayers = ref([]);
const opponentDecks = ref([]);
const selectedOpponentDeckId = ref("");
const opponentDeck = ref(null);
const deckFilter = ref("");
const format = ref(initialFormat);
const isLoadingLocalDeck = ref(false);
const isLoadingOpponentDecks = ref(false);
const isLoadingOpponentDeck = ref(false);
const opponentError = ref("");

const maxLocalHistoryEntries = 101;
const localHistory = ref({ entries: [], index: 0 });
let lastLocalHistorySnapshot = "";

function captureLocalGameState() {
  const allCards = [...library.value, ...opponentLibrary.value, ...cardsInZones.value];
  return JSON.parse(JSON.stringify({
    library: library.value.map((card) => card.gameId),
    opponentLibrary: opponentLibrary.value.map((card) => card.gameId),
    cardsInZones: cardsInZones.value.map((card) => card.gameId),
    cardStates: allCards.map((card) => {
      const inPlayArea = isPlayArea(card.zone);
      return {
        gameId: card.gameId,
        owner: card.owner,
        zone: card.zone || null,
        tapped: inPlayArea && card.tapped,
        counters: inPlayArea ? card.counters : [],
        attackTargetId: card.attackTargetId || null,
        defenderId: card.defenderId || null,
        stackTargetId: card.stackTargetId || null,
        blockedAttackerId: card.blockedAttackerId || null,
        damageAssignment: card.damageAssignment || null,
        markedDamage: card.markedDamage || 0,
        faceDown: card.faceDown,
        faceIndex: inPlayArea || isHandZone(card.zone) ? card.faceIndex : 0,
        groupId: card.groupId,
        groupOrder: card.groupOrder,
        stackOrder: card.stackOrder ?? null,
        position: card.position || null,
        isToken: Boolean(card.isToken)
      };
    }),
    life: life.value,
    opponentLife: opponentLife.value,
    poison: poison.value,
    opponentPoison: opponentPoison.value,
    commanderTax: commanderTax.value,
    opponentCommanderTax: opponentCommanderTax.value,
    cardsDrawnThisTurn: cardsDrawnThisTurn.value,
    localFlow: localFlow.value,
    format: format.value,
    openingHandDrawn: openingHandDrawn.value,
    mulliganCount: mulliganCount.value,
    openingHandKept: openingHandKept.value
  }));
}

function localGameSnapshot() {
  return JSON.stringify(captureLocalGameState());
}

function pruneLocalCardDefinitions() {
  const referencedCardIds = new Set([
    ...library.value,
    ...opponentLibrary.value,
    ...cardsInZones.value
  ].map((card) => card.gameId));
  for (const snapshot of localHistory.value.entries) {
    for (const card of JSON.parse(snapshot).cardStates) referencedCardIds.add(card.gameId);
  }
  for (const gameId of localCardDefinitions.keys()) {
    if (!referencedCardIds.has(gameId)) localCardDefinitions.delete(gameId);
  }
}

function resetLocalHistory() {
  lastLocalHistorySnapshot = localGameSnapshot();
  localHistory.value = { entries: [lastLocalHistorySnapshot], index: 0 };
  pruneLocalCardDefinitions();
}

function restoreLocalGameState(state) {
  const cardStates = new Map(state.cardStates.map((card) => [card.gameId, card]));
  const restoreCard = (gameId) => {
    const definition = localCardDefinitions.get(gameId);
    const cardState = cardStates.get(gameId);
    if (!definition || !cardState) throw new Error("The local game history is incomplete.");
    const card = {
      ...definition,
      ...cardState,
      gameId,
      counterDraft: "+1/+1",
      counterNameDraft: ""
    };
    if (cardState.zone === null) delete card.zone;
    return card;
  };
  library.value = state.library.map(restoreCard);
  opponentLibrary.value = state.opponentLibrary.map(restoreCard);
  cardsInZones.value = state.cardsInZones.map(restoreCard);
  life.value = state.life;
  opponentLife.value = state.opponentLife;
  poison.value = state.poison ?? 0;
  opponentPoison.value = state.opponentPoison ?? 0;
  commanderTax.value = state.commanderTax ?? 0;
  opponentCommanderTax.value = state.opponentCommanderTax ?? 0;
  cardsDrawnThisTurn.value = state.cardsDrawnThisTurn ?? 0;
  localFlow.value = state.localFlow || { activePlayerId: "local", priorityPlayerId: null, turnNumber: 1, stepIndex: 0 };
  format.value = state.format;
  openingHandDrawn.value = state.openingHandDrawn;
  mulliganCount.value = state.mulliganCount;
  openingHandKept.value = state.openingHandKept;
  groupSelection.value = null;
  damageDrafts.value = {};
  draggedCardId.value = null;
  draggedCardElement.value = null;
  draggedCardOffset.value = null;
  focusedCard.value = null;
  pinnedCardId.value = null;
}

resetLocalHistory();
watch(() => cardsInZones.value.map((card) => [card.gameId, card.zone]), (zones) => {
  const currentZones = new Map(zones);
  if (trackedCardZones) {
    const newlyPlaced = [...currentZones].filter(([gameId, zone]) => trackedCardZones.get(gameId) !== zone)
      .map(([gameId]) => gameId);
    const activeCardIds = new Set(currentZones.keys());
    newlyPlacedCardIds.value = new Set([
      ...[...newlyPlacedCardIds.value].filter((gameId) => activeCardIds.has(gameId)),
      ...newlyPlaced
    ]);
  }
  trackedCardZones = currentZones;
}, { immediate: true, flush: "post" });
watch(localGameSnapshot, (snapshot) => {
  if (isLiveGame.value || snapshot === lastLocalHistorySnapshot) return;
  const entries = localHistory.value.entries.slice(0, localHistory.value.index + 1);
  entries.push(snapshot);
  if (entries.length > maxLocalHistoryEntries) entries.shift();
  localHistory.value = { entries, index: entries.length - 1 };
  lastLocalHistorySnapshot = snapshot;
  pruneLocalCardDefinitions();
}, { flush: "post" });

const localUndoAvailable = computed(() => !isLiveGame.value && localHistory.value.index > 0);
const localRedoAvailable = computed(() => !isLiveGame.value &&
  localHistory.value.index < localHistory.value.entries.length - 1);
const liveUndo = computed(() => multiplayerRoom.value?.game?.undo);
const isUndoPending = computed(() => Boolean(liveUndo.value?.pending));
const isLiveUndoPreviewing = computed(() => Boolean(liveUndoPreview.value && !isUndoPending.value));
const canRequestUndo = computed(() => Boolean(isLiveGame.value &&
  liveOwnPlayer.value?.id === liveGameFlow.value?.activePlayerId &&
  (liveUndo.value?.available || 0) > 0 && !isUndoPending.value));
const canRespondToUndo = computed(() => Boolean(isUndoPending.value &&
  liveUndo.value.pending.requestedBy !== liveOwnPlayer.value?.id));

function undoLocalActions(count = 1) {
  if (!Number.isInteger(count) || count < 1 || count > localHistory.value.index) return;
  const nextIndex = localHistory.value.index - count;
  const snapshot = localHistory.value.entries[nextIndex];
  const previousLife = life.value;
  lastLocalHistorySnapshot = snapshot;
  localHistory.value = { ...localHistory.value, index: nextIndex };
  restoreLocalGameState(JSON.parse(snapshot));
  if (life.value !== previousLife) recordLifeChange(life.value - previousLife);
}

function redoLocalAction() {
  if (!localRedoAvailable.value) return;
  const nextIndex = localHistory.value.index + 1;
  const snapshot = localHistory.value.entries[nextIndex];
  const previousLife = life.value;
  lastLocalHistorySnapshot = snapshot;
  localHistory.value = { ...localHistory.value, index: nextIndex };
  restoreLocalGameState(JSON.parse(snapshot));
  if (life.value !== previousLife) recordLifeChange(life.value - previousLife);
}

const zones = computed(() => zoneDefinitions.map((zone) => ({
  ...zone,
  cards: cardsInZones.value.filter((card) => card.zone === zone.key),
  entries: groupZoneCards(cardsInZones.value.filter((card) => card.zone === zone.key))
})));
const stackCards = computed(() => zones.value.find((zone) => zone.key === "stack")?.cards
  .slice()
  .sort((first, second) => (first.stackOrder ?? cardsInZones.value.indexOf(first)) -
    (second.stackOrder ?? cardsInZones.value.indexOf(second))) || []);
const draggedCard = computed(() => cardsInZones.value.find((card) => card.gameId === draggedCardId.value));
const showCommanderZones = computed(() => format.value === "commander" || cardsInZones.value.some((card) =>
  card.zone === "command" || card.zone === "opponent-command"
));
const localZones = computed(() => zones.value.filter((zone) =>
  !zone.key.startsWith("opponent-") && zone.key !== "stack" && (zone.key !== "command" || showCommanderZones.value)
));
const availableZoneDefinitions = computed(() => zoneDefinitions.filter((zone) =>
  (!multiplayerMode.value || !zone.key.startsWith("opponent-") || zone.key === "opponent-battlefield") &&
  (!["command", "opponent-command"].includes(zone.key) || showCommanderZones.value)
));
const opponentZones = computed(() => zones.value.filter((zone) =>
  zone.key.startsWith("opponent-") && zone.key !== "opponent-stack" &&
  (zone.key !== "opponent-command" || showCommanderZones.value)
));
const localDeckOptions = computed(() => props.localDecks.map((deck) => ({
  id: deck._id,
  name: deck.name,
  ownerId: deck.ownerId || props.localPlayer?.id,
  ownerUsername: props.localPlayer?.username,
  hasCommander: deckHasCommander(deck)
})));
const playtestDecks = computed(() => [...localDeckOptions.value, ...opponentDecks.value]);
const availableOnlineDecks = computed(() => props.localDecks.filter((deck) =>
  deckMatchesFormat(deck, multiplayerRoom.value?.format || liveFormat.value)
));
const selectedLiveDeckCompatible = computed(() => availableOnlineDecks.value.some((deck) =>
  deck._id === liveDeckId.value
));
watch(liveDeckId, (deckId) => {
  const selectedDeck = props.localDecks.find((deck) => deck._id === deckId);
  if (!multiplayerRoom.value && deckHasCommander(selectedDeck)) {
    liveFormat.value = "commander";
  }
});
watch(liveFormat, (selectedFormat) => {
  const selectedDeck = props.localDecks.find((deck) => deck._id === liveDeckId.value);
  if (!multiplayerRoom.value && selectedDeck && !deckMatchesFormat(selectedDeck, selectedFormat)) {
    liveDeckId.value = "";
  }
});
watch(() => multiplayerRoom.value?.format, (roomFormat) => {
  const selectedDeck = props.localDecks.find((deck) => deck._id === liveDeckId.value);
  if (roomFormat && selectedDeck && !deckMatchesFormat(selectedDeck, roomFormat)) {
    liveDeckId.value = "";
  }
});
const selectedOpponentDeck = computed(() =>
  playtestDecks.value.find((deckOption) => deckOption.id === selectedOpponentDeckId.value)
);
const filteredPlaytestDecks = computed(() => {
  const compatibleDecks = playtestDecks.value.filter((deckOption) => deckMatchesFormat(deckOption, format.value));
  const query = deckFilter.value.trim().toLowerCase();
  if (!query) return compatibleDecks;
  return compatibleDecks.filter((deckOption) =>
    `${deckOption.name} ${deckOption.ownerUsername || ""}`.toLowerCase().includes(query)
  );
});
const filteredLibrarySearchResults = computed(() => {
  const query = librarySearchQuery.value.trim().toLowerCase();
  if (!query) return librarySearchResults.value;
  return librarySearchResults.value.filter((card) =>
    `${card.name} ${card.typeLine || ""} ${card.oracleText || ""}`.toLowerCase().includes(query)
  );
});
const selectedLibrarySearchCount = computed(() =>
  librarySearchResults.value.filter((card) => card.selected).length
);
const selectedGroupCard = computed(() => cardsInZones.value.find((card) => card.gameId === groupSelection.value));
const liveOwnPlayer = computed(() => multiplayerRoom.value?.players.find((player) => player.isSelf));
const liveOpponent = computed(() => multiplayerRoom.value?.players.find((player) => !player.isSelf));
const isLiveGame = computed(() => multiplayerMode.value && Boolean(multiplayerRoom.value?.game));
const liveGameFlow = computed(() => multiplayerRoom.value?.game?.flow);
const liveDisplayFlow = computed(() => liveUndoPreview.value?.game?.flow || liveGameFlow.value);
const liveFlowPlayer = computed(() => multiplayerRoom.value?.players.find((player) =>
  player.id === liveGameFlow.value?.activePlayerId
));
const livePriorityPlayer = computed(() => multiplayerRoom.value?.players.find((player) =>
  player.id === liveGameFlow.value?.priorityPlayerId
));
const liveDisplayFlowPlayer = computed(() => multiplayerRoom.value?.players.find((player) =>
  player.id === liveDisplayFlow.value?.activePlayerId
));
const liveDisplayPriorityPlayer = computed(() => multiplayerRoom.value?.players.find((player) =>
  player.id === liveDisplayFlow.value?.priorityPlayerId
));
const localDisplayFlow = computed(() => ({
  ...turnSteps[localFlow.value.stepIndex],
  turnNumber: localFlow.value.turnNumber,
  activePlayerId: localFlow.value.activePlayerId,
  priorityPlayerId: localFlow.value.priorityPlayerId,
  hasPriority: turnSteps[localFlow.value.stepIndex].hasPriority
}));
const localActivePlayerName = computed(() => localFlow.value.activePlayerId === "local" ? "Local player" : "Opponent");
const localPriorityPlayerName = computed(() => localFlow.value.priorityPlayerId === "local" ? "Local player" : "Opponent");
const activeCombatOwner = computed(() => isLiveGame.value
  ? liveGameFlow.value?.activePlayerId === liveOwnPlayer.value?.id ? "local" : "opponent"
  : localFlow.value.activePlayerId);
const liveDisplayOwnPlayer = computed(() => liveUndoPreview.value?.players.find((player) => player.isSelf) ||
  liveOwnPlayer.value);
const liveDisplayOpponent = computed(() => liveUndoPreview.value?.players.find((player) => !player.isSelf) ||
  liveOpponent.value);
const canControlLiveFlow = computed(() => Boolean(liveGameFlow.value?.started &&
  liveFlowPlayer.value?.isSelf && !isLiveUndoPreviewing.value));
const canPassLivePriority = computed(() => Boolean(liveGameFlow.value?.started &&
  livePriorityPlayer.value?.isSelf && !isLiveUndoPreviewing.value));
const canEndLiveTurn = computed(() => Boolean(canControlLiveFlow.value &&
  (canPassLivePriority.value || (liveGameFlow.value?.canEndTurn && !liveGameFlow.value?.hasPriority))));
const priorityCountdownVisible = computed(() => !liveGameFlow.value?.priorityHeld ||
  priorityTimeRemainingMs.value <= 60_000);
const priorityTimeProgress = computed(() => {
  const duration = liveGameFlow.value?.priorityDurationMs || 0;
  const displayDuration = liveGameFlow.value?.priorityHeld ? 60_000 : duration;
  return displayDuration
    ? Math.min(1, Math.max(0, priorityTimeRemainingMs.value / displayDuration))
    : 0;
});
const hasDrawnOpeningHand = computed(() => isLiveGame.value
  ? Boolean(liveOwnPlayer.value?.openingHandDrawn)
  : openingHandDrawn.value);
const hasKeptOpeningHand = computed(() => isLiveGame.value
  ? Boolean(liveOwnPlayer.value?.openingHandKept)
  : openingHandKept.value);
const canUseLiveGameActions = computed(() => {
  if (!isLiveGame.value) return true;
  if (isUndoPending.value || isLiveUndoPreviewing.value) return false;
  if (!hasKeptOpeningHand.value) return false;
  if (!liveGameFlow.value?.started) return true;
  const controllerId = liveGameFlow.value.priorityPlayerId || liveGameFlow.value.activePlayerId;
  return controllerId === liveOwnPlayer.value?.id;
});
const canMoveLiveCardsToGraveyard = computed(() => Boolean(isLiveGame.value &&
  hasKeptOpeningHand.value && !isUndoPending.value && !isLiveUndoPreviewing.value));
const openingHandMulliganCount = computed(() => isLiveGame.value
  ? liveOwnPlayer.value?.mulliganCount || 0
  : mulliganCount.value);
const openingHandButtonLabel = computed(() => hasDrawnOpeningHand.value
  ? `Draw ${Math.max(1, 6 - openingHandMulliganCount.value)}`
  : "Draw 7");
const openingHandButtonDisabled = computed(() => hasKeptOpeningHand.value ||
  isUndoPending.value ||
  isLiveUndoPreviewing.value ||
  (hasDrawnOpeningHand.value
    ? openingHandMulliganCount.value >= 6
    : !library.value.length));
const liveSessionKey = `manabench-live-room:${props.localPlayer?.id || "guest"}`;

watch(() => liveGameFlow.value?.priorityDeadlineAt, (deadline) => {
  if (priorityCountdownInterval) clearInterval(priorityCountdownInterval);
  priorityCountdownInterval = null;
  if (!deadline) {
    prioritySecondsRemaining.value = 0;
    priorityTimeRemainingMs.value = 0;
    return;
  }
  const updateCountdown = () => {
    priorityTimeRemainingMs.value = Math.max(0, deadline - Date.now());
    prioritySecondsRemaining.value = Math.ceil(priorityTimeRemainingMs.value / 1000);
  };
  updateCountdown();
  priorityCountdownInterval = setInterval(updateCountdown, 250);
});

watch(() => liveUndo.value?.available, (available) => {
  if (isUndoPending.value) return;
  if (!available || undoActionCount.value > available) {
    undoActionCount.value = 0;
    liveUndoPreview.value = null;
    liveUndoPreviewCode.value = "";
  }
});

onMounted(() => {
  loadOpponentDecks();
  loadRecentPlayers();
  const savedRoomCode = sessionStorage.getItem(liveSessionKey);
  if (savedRoomCode && props.isAuthenticated) {
    multiplayerMode.value = true;
    liveRoomCode.value = savedRoomCode;
    liveDialog.value?.showModal();
    connectMultiplayer().catch((caught) => {
      opponentError.value = caught.message;
    });
  }
});

function removePlayerCards(owner) {
  const removedCards = cardsInZones.value.filter((card) => card.owner === owner);
  for (const card of removedCards) clearLocalCombatLinks(card);
  const removedGroupIds = new Set(removedCards.map((card) => card.groupId).filter(Boolean));
  cardsInZones.value = cardsInZones.value.filter((card) => card.owner !== owner);

  for (const groupId of removedGroupIds) {
    const remainingCards = cardsInZones.value.filter((card) => card.groupId === groupId);
    if (remainingCards.length === 1) {
      remainingCards[0].groupId = null;
      remainingCards[0].groupOrder = null;
    }
  }
  if (removedCards.some((card) => card.gameId === groupSelection.value)) groupSelection.value = null;
}

async function selectLocalDeck(deckId) {
  if (deckId && deckId === selectedOpponentDeckId.value) {
    opponentError.value = "Each player must choose a different deck.";
    return;
  }

  selectedLocalDeckId.value = deckId;
  localDeck.value = null;
  library.value = [];
  cardsDrawnThisTurn.value = 0;
  openingHandDrawn.value = false;
  mulliganCount.value = 0;
  openingHandKept.value = false;
  poison.value = 0;
  opponentPoison.value = 0;
  commanderTax.value = 0;
  localFlow.value = { activePlayerId: "local", priorityPlayerId: null, turnNumber: 1, stepIndex: 0 };
  resetLocalCombatDamage();
  removePlayerCards("local");
  isLoadingLocalDeck.value = false;
  opponentError.value = "";
  resetLocalHistory();
  if (!deckId) return;

  isLoadingLocalDeck.value = true;
  try {
    const deckOption = playtestDecks.value.find((option) => option.id === deckId);
    if (!deckOption?.ownerId) {
      opponentError.value = "That deck is no longer available.";
      return;
    }
    const deck = await getPlayerDeck(deckOption.ownerId, deckId);
    if (selectedLocalDeckId.value !== deckId) return;
    localDeck.value = deck;
    const deckState = createDeckState(deck.cards);
    library.value = deckState.library;
    cardsInZones.value.push(...deckState.commanderCards);
    setLocalFormat(deckState.commanderCards.length ? "commander" : "constructed");
    resetLocalHistory();
  } catch (caught) {
    if (selectedLocalDeckId.value === deckId) {
      opponentError.value = `Couldn't load your deck: ${caught.message}`;
    }
  } finally {
    if (selectedLocalDeckId.value === deckId) isLoadingLocalDeck.value = false;
  }
}

async function loadOpponentDecks() {
  if (!props.isAuthenticated) return;
  isLoadingOpponentDecks.value = true;
  opponentError.value = "";
  try {
    opponentDecks.value = await getOpponentDecks();
  } catch (caught) {
    opponentError.value = `Couldn't load available decks: ${caught.message}`;
  } finally {
    isLoadingOpponentDecks.value = false;
  }
}

async function loadRecentPlayers() {
  if (!props.isAuthenticated) return;
  try {
    recentPlayers.value = await getRecentPlayers();
  } catch (caught) {
    opponentError.value = `Couldn't load recent players: ${caught.message}`;
  }
}

function backupSoloGame() {
  if (soloGameBackup) return;
  soloGameBackup = JSON.parse(JSON.stringify({
    library: library.value,
    opponentLibrary: opponentLibrary.value,
    cardsInZones: cardsInZones.value,
    localDeck: localDeck.value,
    opponentDeck: opponentDeck.value,
    selectedLocalDeckId: selectedLocalDeckId.value,
    selectedOpponentDeckId: selectedOpponentDeckId.value,
    life: life.value,
    opponentLife: opponentLife.value,
    poison: poison.value,
    opponentPoison: opponentPoison.value,
    cardsDrawnThisTurn: cardsDrawnThisTurn.value,
    localFlow: localFlow.value,
    damageDrafts: JSON.parse(JSON.stringify(damageDrafts.value)),
    format: format.value,
    openingHandDrawn: openingHandDrawn.value,
    mulliganCount: mulliganCount.value,
    openingHandKept: openingHandKept.value,
    localHistory: JSON.parse(JSON.stringify(localHistory.value))
  }));
}

function restoreSoloGame() {
  if (!soloGameBackup) return;
  trackedCardZones = null;
  newlyPlacedCardIds.value = new Set();
  library.value = soloGameBackup.library;
  opponentLibrary.value = soloGameBackup.opponentLibrary;
  cardsInZones.value = soloGameBackup.cardsInZones;
  localDeck.value = soloGameBackup.localDeck;
  opponentDeck.value = soloGameBackup.opponentDeck;
  selectedLocalDeckId.value = soloGameBackup.selectedLocalDeckId;
  selectedOpponentDeckId.value = soloGameBackup.selectedOpponentDeckId;
  life.value = soloGameBackup.life;
  opponentLife.value = soloGameBackup.opponentLife;
  poison.value = soloGameBackup.poison;
  opponentPoison.value = soloGameBackup.opponentPoison;
  cardsDrawnThisTurn.value = soloGameBackup.cardsDrawnThisTurn;
  localFlow.value = soloGameBackup.localFlow;
  damageDrafts.value = soloGameBackup.damageDrafts || {};
  format.value = soloGameBackup.format;
  openingHandDrawn.value = soloGameBackup.openingHandDrawn;
  mulliganCount.value = soloGameBackup.mulliganCount;
  openingHandKept.value = soloGameBackup.openingHandKept;
  localHistory.value = soloGameBackup.localHistory;
  lastLocalHistorySnapshot = localGameSnapshot();
  soloGameBackup = null;
}

function recordLifeChange(change) {
  if (pendingLifeHistory) {
    pendingLifeHistory.change += change;
  } else {
    pendingLifeHistory = { change };
  }
  pendingLifeHistory.changedAt = Date.now();
  if (lifeHistoryTimer) clearTimeout(lifeHistoryTimer);
  lifeHistoryTimer = setTimeout(() => {
    if (pendingLifeHistory.change !== 0) {
      lifeHistory.value.unshift({
        id: nextLifeHistoryId++,
        change: pendingLifeHistory.change,
        changedAt: pendingLifeHistory.changedAt
      });
    }
    pendingLifeHistory = null;
    lifeHistoryTimer = null;
  }, 5000);
}

function openLifeHistory() {
  lifeHistoryDialog.value?.showModal();
}

function formatLifeHistoryTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

function applyLiveRoomState(room) {
  const previousTurnNumber = multiplayerRoom.value?.game?.flow?.turnNumber;
  multiplayerRoom.value = room;
  if (room.game?.flow?.turnNumber !== previousTurnNumber) {
    damageDrafts.value = {};
    cardsDrawnThisTurn.value = 0;
  }
  liveRoomCode.value = room.code;
  resumableRoom.value = null;

  const pendingPreview = room.game?.undo?.pending?.preview;
  if (room.code !== liveZoneRoomCode) {
    liveZoneRoomCode = room.code;
    trackedCardZones = null;
    newlyPlacedCardIds.value = new Set();
  }
  if (pendingPreview) {
    liveUndoPreview.value = pendingPreview;
    liveUndoPreviewCode.value = room.code;
    undoActionCount.value = room.game.undo.pending.actionCount;
  } else if (liveUndoPreview.value &&
    (liveUndoPreviewCode.value !== room.code || liveUndoPreview.value.revision !== room.revision)) {
    liveUndoPreview.value = null;
    liveUndoPreviewCode.value = "";
    undoActionCount.value = 0;
  }

  if (room.status === "closed") {
    if (room.result && gameResult.value?.roomCode !== room.code) {
      gameResult.value = { ...room.result, roomCode: room.code };
      emit("game-result");
      nextTick(() => gameResultDialog.value?.showModal());
    }
    liveUndoPreview.value = null;
    liveUndoPreviewCode.value = "";
    undoActionCount.value = 0;
    sessionStorage.removeItem(liveSessionKey);
    multiplayerRoom.value = null;
    liveRoomCode.value = "";
    multiplayerMode.value = false;
    lastConfirmedLiveLife = null;
    lastConfirmedLiveRoomCode = "";
    liveDialog.value?.close();
    restoreSoloGame();
    if (!room.result) opponentError.value = "The online game has ended.";
    return;
  }

  sessionStorage.setItem(liveSessionKey, room.code);
  if (!room.game) return;

  backupSoloGame();
  const self = room.players.find((player) => player.isSelf);
  if (!self) return;
  if (!pendingPreview) {
    if (lastConfirmedLiveRoomCode === room.code && lastConfirmedLiveLife !== null && self.life !== lastConfirmedLiveLife) {
      recordLifeChange(self.life - lastConfirmedLiveLife);
    }
    lastConfirmedLiveLife = self.life;
    lastConfirmedLiveRoomCode = room.code;
  }
  const preview = pendingPreview || (liveUndoPreviewCode.value === room.code &&
    liveUndoPreview.value?.revision === room.revision ? liveUndoPreview.value : null);
  const displayPlayers = preview
    ? room.players.map((player) => ({
      ...player,
      ...preview.players.find((historicalPlayer) => historicalPlayer.id === player.id),
      connected: player.connected,
      isSelf: player.isSelf
    }))
    : room.players;
  const displayGame = preview?.game || room.game;
  const displaySelf = displayPlayers.find((player) => player.isSelf);
  const other = displayPlayers.find((player) => !player.isSelf);
  cardsDrawnThisTurn.value = displaySelf.cardsDrawnThisTurn || 0;
  cardsInZones.value = displayGame.cards.map((card) => ({
    ...card,
    owner: card.isMine ? "local" : "opponent"
  }));
  for (let index = 0; index < (other?.handCount || 0); index += 1) {
    cardsInZones.value.push({
      gameId: `hidden-opponent-hand-${index}`,
      name: "Hidden card",
      owner: "opponent",
      zone: "opponent-hand",
      faceDown: true,
      tapped: false,
      counters: [],
      counterDraft: "",
      counterNameDraft: "",
      faces: [],
      groupId: null,
      groupOrder: null
    });
  }
  library.value = Array.from({ length: displaySelf.libraryCount }, (_, index) => ({ gameId: `hidden-library-${index}` }));
  opponentLibrary.value = Array.from({ length: other?.libraryCount || 0 }, (_, index) => ({ gameId: `hidden-opponent-library-${index}` }));
  localDeck.value = { id: liveDeckId.value, name: displaySelf.deckName };
  opponentDeck.value = other ? { name: other.deckName } : null;
  life.value = displaySelf.life;
  opponentLife.value = other?.life ?? null;
  poison.value = displaySelf.poison || 0;
  opponentPoison.value = other?.poison || 0;
  format.value = displayGame.format;
  groupSelection.value = null;
  focusedCard.value = null;
  pinnedCardId.value = null;
  liveDialog.value?.close();
}

function emitLive(event, payload) {
  return new Promise((resolve, reject) => {
    const socket = multiplayerSocket.value;
    if (!socket?.connected) {
      reject(new Error("Connecting to the game server. Try again in a moment."));
      return;
    }
    socket.timeout(10000).emit(event, payload, (timeoutError, response) => {
      if (timeoutError) {
        reject(new Error("The game server did not respond. Please try again."));
      } else if (!response?.ok) {
        reject(new Error(response?.error || "The game action failed."));
      } else {
        if (response.state) applyLiveRoomState(response.state);
        resolve(response);
      }
    });
  });
}

async function findActiveLiveRoom() {
  try {
    const response = await emitLive("room:find-active", {});
    resumableRoom.value = response.room;
    if (response.room) opponentError.value = "";
  } catch (caught) {
    opponentError.value = caught.message;
  }
}

function connectMultiplayer() {
  if (multiplayerSocket.value?.connected) return Promise.resolve();
  if (liveConnectionPromise) return liveConnectionPromise;

  const socket = io({
    autoConnect: false,
    auth: { token: localStorage.getItem("manabench-session-token") }
  });
  multiplayerSocket.value = socket;
  liveConnectionPromise = new Promise((resolve, reject) => {
    let connecting = true;
    socket.on("connect", async () => {
      isLiveConnected.value = true;
      const savedCode = sessionStorage.getItem(liveSessionKey);
      if (savedCode) {
        liveRoomCode.value = savedCode;
        try {
          await emitLive("room:resume", { code: savedCode });
        } catch (caught) {
          sessionStorage.removeItem(liveSessionKey);
          liveRoomCode.value = "";
          opponentError.value = caught.message;
          await findActiveLiveRoom();
        }
      } else {
        await findActiveLiveRoom();
      }
      if (connecting) {
        connecting = false;
        liveConnectionPromise = null;
        resolve();
      }
    });
    socket.on("disconnect", () => {
      isLiveConnected.value = false;
    });
    socket.on("connect_error", (caught) => {
      isLiveConnected.value = false;
      opponentError.value = caught.message || "Could not connect to the game server.";
      if (connecting) {
        connecting = false;
        liveConnectionPromise = null;
        reject(caught);
      }
    });
    socket.on("room:state", applyLiveRoomState);
    socket.connect();
  });
  return liveConnectionPromise;
}

async function openOnlinePlaytest() {
  if (!props.isAuthenticated) return;
  multiplayerMode.value = true;
  opponentError.value = "";
  loadRecentPlayers();
  liveDeckId.value = localDeckOptions.value.some((deck) => deck.id === selectedLocalDeckId.value)
    ? selectedLocalDeckId.value
    : localDeckOptions.value[0]?.id || "";
  liveInviteCode.value = new URLSearchParams(window.location.search).get("room") || "";
  if (!liveDialog.value?.open) liveDialog.value?.showModal();
  try {
    await connectMultiplayer();
  } catch (caught) {
    opponentError.value = caught.message;
  }
}

function closeOnlineLobby() {
  if (multiplayerRoom.value) return;
  multiplayerMode.value = false;
  liveDialog.value?.close();
}

function dismissGameResult() {
  gameResultDialog.value?.close();
  gameResult.value = null;
}

async function createLiveRoom() {
  if (!liveDeckId.value) {
    opponentError.value = "Choose one of your saved decks first.";
    return;
  }
  isLiveBusy.value = true;
  opponentError.value = "";
  try {
    await emitLive("room:create", { deckId: liveDeckId.value, format: liveFormat.value });
  } catch (caught) {
    opponentError.value = caught.message;
  } finally {
    isLiveBusy.value = false;
  }
}

async function joinLiveRoom() {
  const code = liveInviteCode.value.trim().toUpperCase();
  if (!/^[A-F0-9]{8}$/.test(code)) {
    opponentError.value = "Enter the 8-character room code.";
    return;
  }
  isLiveBusy.value = true;
  opponentError.value = "";
  try {
    await emitLive("room:join", { code });
  } catch (caught) {
    opponentError.value = caught.message;
    if (caught.message === "You are already in this game. Reconnect instead.") {
      await findActiveLiveRoom();
    }
  } finally {
    isLiveBusy.value = false;
  }
}

async function reconnectLiveRoom() {
  if (!resumableRoom.value || isLiveBusy.value) return;
  isLiveBusy.value = true;
  opponentError.value = "";
  try {
    await emitLive("room:resume", { code: resumableRoom.value.code });
  } catch (caught) {
    opponentError.value = caught.message;
    resumableRoom.value = null;
  } finally {
    isLiveBusy.value = false;
  }
}

async function chooseLiveDeck() {
  if (!liveDeckId.value) {
    opponentError.value = "Choose one of your saved decks first.";
    return;
  }
  isLiveBusy.value = true;
  opponentError.value = "";
  try {
    await emitLive("room:select-deck", { code: liveRoomCode.value, deckId: liveDeckId.value });
  } catch (caught) {
    opponentError.value = caught.message;
  } finally {
    isLiveBusy.value = false;
  }
}

async function copyLiveRoomCode() {
  try {
    await navigator.clipboard.writeText(liveRoomCode.value);
    opponentError.value = "";
  } catch {
    opponentError.value = `Share this room code: ${liveRoomCode.value}`;
  }
}

async function leaveLiveRoom() {
  try {
    if (liveRoomCode.value && multiplayerSocket.value?.connected) {
      await emitLive("room:leave", { code: liveRoomCode.value });
    }
  } catch (caught) {
    opponentError.value = caught.message;
    return;
  }
  sessionStorage.removeItem(liveSessionKey);
  liveUndoPreview.value = null;
  liveUndoPreviewCode.value = "";
  undoActionCount.value = 0;
  multiplayerRoom.value = null;
  liveRoomCode.value = "";
  multiplayerMode.value = false;
  liveDialog.value?.close();
  restoreSoloGame();
}

function exitPlaytest() {
  if (multiplayerRoom.value) {
    leaveLiveRoom().finally(() => emit("exit"));
  } else {
    emit("exit");
  }
}

async function submitLiveAction(action) {
  if (!isLiveGame.value || !liveRoomCode.value || isUndoPending.value || isLiveUndoPreviewing.value) return false;
  try {
    await emitLive("game:action", { code: liveRoomCode.value, action });
    return true;
  } catch (caught) {
    opponentError.value = caught.message;
    return false;
  }
}

async function requestLiveUndo() {
  const count = Number(undoActionCount.value);
  if (!canRequestUndo.value || !Number.isInteger(count) ||
    count < 1 || count > liveUndo.value.available || isUndoBusy.value ||
    liveUndoPreview.value?.revision !== multiplayerRoom.value?.revision) return;
  isUndoBusy.value = true;
  try {
    await emitLive("game:undo-request", {
      code: liveRoomCode.value,
      actionCount: count,
      expectedRevision: liveUndoPreview.value.revision
    });
  } catch (caught) {
    opponentError.value = caught.message;
  } finally {
    isUndoBusy.value = false;
  }
}

async function stageLiveUndo(step) {
  if (!canRequestUndo.value || isUndoBusy.value) return;
  const nextCount = undoActionCount.value + step;
  if (nextCount < 0 || nextCount > liveUndo.value.available) return;
  if (!nextCount) {
    undoActionCount.value = 0;
    liveUndoPreview.value = null;
    liveUndoPreviewCode.value = "";
    applyLiveRoomState(multiplayerRoom.value);
    return;
  }

  isUndoBusy.value = true;
  try {
    const response = await emitLive("game:undo-preview", {
      code: liveRoomCode.value,
      actionCount: nextCount
    });
    if (response.preview.revision !== multiplayerRoom.value?.revision) {
      throw new Error("The game changed. Try previewing the rewind again.");
    }
    undoActionCount.value = nextCount;
    liveUndoPreview.value = response.preview;
    liveUndoPreviewCode.value = liveRoomCode.value;
    applyLiveRoomState(multiplayerRoom.value);
  } catch (caught) {
    opponentError.value = caught.message;
  } finally {
    isUndoBusy.value = false;
  }
}

async function respondToLiveUndo(accept) {
  if (!canRespondToUndo.value || isUndoBusy.value) return;
  isUndoBusy.value = true;
  try {
    await emitLive("game:undo-response", { code: liveRoomCode.value, accept });
  } catch (caught) {
    opponentError.value = caught.message;
  } finally {
    isUndoBusy.value = false;
  }
}

function openTokenDialog() {
  tokenSearchQuery.value = "";
  tokenSearchResults.value = [];
  tokenSearchError.value = "";
  tokenQuantity.value = 1;
  tokenDialog.value?.showModal();
}

async function searchTokens() {
  const query = tokenSearchQuery.value.trim();
  if (!query) {
    tokenSearchResults.value = [];
    tokenSearchError.value = "Enter a token name or search phrase.";
    return;
  }
  isSearchingTokens.value = true;
  tokenSearchError.value = "";
  try {
    const response = await searchCards(`is:token ${query}`);
    tokenSearchResults.value = response.data;
    if (!response.data.length) tokenSearchError.value = "No tokens found. Try another search.";
  } catch (caught) {
    tokenSearchResults.value = [];
    tokenSearchError.value = caught.message;
  } finally {
    isSearchingTokens.value = false;
  }
}

async function createToken(card) {
  if (isCreatingToken.value) return;
  const count = Number(tokenQuantity.value);
  if (!Number.isInteger(count) || count < 1 || count > 20) {
    tokenSearchError.value = "Choose a quantity from 1 to 20.";
    return;
  }
  isCreatingToken.value = true;
  tokenSearchError.value = "";
  const token = {
    scryfallId: card.id,
    name: card.name,
    imageUrl: card.imageUrl || "",
    typeLine: card.type_line || "",
    oracleText: card.oracleText || "",
    manaCost: card.mana_cost || "",
    manaValue: card.mana_value ?? null,
    colors: card.colors || [],
    colorIdentity: card.color_identity || [],
    keywords: card.keywords || [],
    rarity: card.rarity || "",
    set: card.set || "",
    setName: card.setName || "",
    producedMana: card.producedMana || [],
    power: card.power ?? null,
    toughness: card.toughness ?? null,
    loyalty: card.loyalty ?? null,
    defense: card.defense ?? null,
    faces: card.faces || []
  };
  try {
    if (isLiveGame.value) {
      const succeeded = await submitLiveAction({ type: "create-token", token, count });
      if (!succeeded) return;
    } else {
      for (let index = 0; index < count; index += 1) {
        const tokenCard = {
          ...createGameCard(token, "local"),
          zone: "battlefield",
          isToken: true
        };
        if (isCreatureCard(tokenCard)) addSummoningSicknessCounter(tokenCard);
        initializeBattleDefense(tokenCard);
        cardsInZones.value.push(tokenCard);
      }
    }
    tokenDialog.value?.close();
  } finally {
    isCreatingToken.value = false;
  }
}

async function explainCard(card, event) {
  if (isExplainingCard.value || card.faceDown || !hasOracleText(card)) return;
  if (event) closeCardActionMenu(event);
  cardExplanation.value = "";
  cardExplanationError.value = "";
  cardExplanationDialog.value?.showModal();
  isExplainingCard.value = true;
  try {
    const { explanation } = await explainCardRules({
      scryfallId: card.scryfallId,
      name: card.name,
      manaCost: card.manaCost || "",
      manaValue: card.manaValue ?? null,
      colors: card.colors || [],
      colorIdentity: card.colorIdentity || [],
      keywords: card.keywords || [],
      rarity: card.rarity || "",
      set: card.set || "",
      setName: card.setName || "",
      producedMana: card.producedMana || [],
      typeLine: card.typeLine || "",
      power: card.power ?? null,
      toughness: card.toughness ?? null,
      loyalty: card.loyalty ?? null,
      defense: card.defense ?? null,
      oracleText: card.oracleText || "",
      faces: card.faces || [],
      faceIndex: card.faceIndex || 0
    });
    cardExplanation.value = explanation;
  } catch (caught) {
    cardExplanationError.value = caught.message || "Could not explain this card right now.";
  } finally {
    isExplainingCard.value = false;
  }
}

async function openLibrarySearch() {
  if (isLibrarySearchBusy.value || isUndoPending.value || !canUseLiveGameActions.value) return;
  librarySearchQuery.value = "";
  librarySearchError.value = "";
  hoveredCardPreview.value = null;
  isLibrarySearchBusy.value = true;
  try {
    const cards = isLiveGame.value
      ? (await emitLive("game:search", { code: liveRoomCode.value })).cards
      : library.value;
    librarySearchResults.value = cards.map((card) => ({
      ...card,
      zone: "library",
      owner: "local",
      selected: false,
      destination: "hand"
    }));
    await nextTick();
    librarySearchDialog.value?.showModal();
  } catch (caught) {
    librarySearchError.value = caught.message;
    await nextTick();
    librarySearchDialog.value?.showModal();
  } finally {
    isLibrarySearchBusy.value = false;
  }
}

async function resolveLibrarySearch() {
  const selectedCards = librarySearchResults.value.filter((card) => card.selected);
  if (!selectedCards.length || isLibrarySearchBusy.value || isUndoPending.value) return;
  isLibrarySearchBusy.value = true;
  librarySearchError.value = "";
  try {
    if (isLiveGame.value) {
      const succeeded = await submitLiveAction({
        type: "library-search",
        cards: selectedCards.map(({ gameId, destination }) => ({ gameId, zone: destination }))
      });
      if (!succeeded) {
        librarySearchError.value = opponentError.value || "Could not move the selected cards.";
        return;
      }
    } else {
      for (const selected of selectedCards) {
        const card = library.value.find((item) => item.gameId === selected.gameId);
        if (!card || !canMoveCardToZone(card, selected.destination)) {
          librarySearchError.value = "The library changed or a selected destination is no longer valid.";
          return;
        }
      }
      for (const selected of selectedCards) {
        const cardIndex = library.value.findIndex((card) => card.gameId === selected.gameId);
        const [card] = library.value.splice(cardIndex, 1);
        moveLocalCardToZone(card, selected.destination, "library");
        card.stackOrder = selected.destination === "stack" ? ++nextStackOrder : null;
        cardsInZones.value.push(card);
      }
      shuffleCards(library.value);
    }
    librarySearchResults.value = [];
    hoveredCardPreview.value = null;
    librarySearchDialog.value?.close();
  } finally {
    isLibrarySearchBusy.value = false;
  }
}

function cancelLibrarySearch() {
  if (isLibrarySearchBusy.value) return;
  librarySearchResults.value = [];
  hoveredCardPreview.value = null;
  librarySearchDialog.value?.close();
}

function clearCardHoverPreview(card, event) {
  if (event.type === "mouseleave" && event.currentTarget.contains(document.activeElement)) return;
  if (event.type === "focusout" && event.currentTarget.contains(event.relatedTarget)) return;
  if (hoveredCardPreview.value === card) hoveredCardPreview.value = null;
}

function showCardHoverPreview(card, event) {
  hoveredCardPreview.value = card;
  if (event.type === "focusin") {
    setCardPreviewPosition(window.innerWidth / 2, window.innerHeight / 2);
  } else {
    setCardPreviewPosition(event.clientX, event.clientY);
  }
}

function moveCardHoverPreview(event) {
  setCardPreviewPosition(event.clientX, event.clientY);
}

function setCardPreviewPosition(x, y) {
  cardPreviewPosition.value = {
    x,
    y,
    left: x > window.innerWidth / 2,
    above: y > window.innerHeight / 2
  };
}

async function submitLiveFlowAction(type, actionFields = {}) {
  const canSubmit = ["flow-pass-priority", "flow-hold-priority"].includes(type)
    ? canPassLivePriority.value
    : canControlLiveFlow.value;
  if (!canSubmit || isLiveFlowBusy.value) return;
  if (type === "flow-advance" && !Object.hasOwn(actionFields, "untapCardIds") &&
    liveGameFlow.value?.step === "Untap step") {
    const tappedPermanents = cardsInZones.value.filter((card) =>
      isPlayArea(card.zone) && card.tapped && sideOfCard(card) === activeCombatOwner.value
    );
    if (tappedPermanents.length) {
      untapPromptCards.value = tappedPermanents;
      selectedUntapCardIds.value = tappedPermanents.map((card) => card.gameId);
      untapDialog.value?.showModal();
      return;
    }
  }
  isLiveFlowBusy.value = true;
  try {
    const submitted = await submitLiveAction({ type, ...actionFields });
    if (submitted && Object.hasOwn(actionFields, "untapCardIds")) cancelUntapSelection();
  } finally {
    isLiveFlowBusy.value = false;
  }
}

function confirmLiveUntapSelection() {
  return submitLiveFlowAction("flow-advance", {
    untapCardIds: [...selectedUntapCardIds.value]
  });
}

async function beginLibraryAction(method) {
  if (isLibraryActionBusy.value || isUndoPending.value) return;
  const count = Number(libraryLookCount.value);
  if (!Number.isInteger(count) || count < 1 || count > library.value.length) {
    opponentError.value = "Choose a valid number of cards to look at.";
    return;
  }
  isLibraryActionBusy.value = true;
  try {
    let cards;
    if (isLiveGame.value) {
      const response = await emitLive("game:look", { code: liveRoomCode.value, action: method, count });
      cards = response.cards;
    } else {
      cards = library.value.slice(-count).reverse();
    }
    if (!cards?.length) return;
    pendingLibraryAction.value = {
      method,
      cards: cards.map((card) => ({ ...card, destination: "top" }))
    };
    await nextTick();
    libraryActionDialog.value?.showModal();
  } catch (caught) {
    opponentError.value = caught.message;
  } finally {
    isLibraryActionBusy.value = false;
  }
}

async function resolveLibraryAction() {
  const pendingAction = pendingLibraryAction.value;
  if (!pendingAction || isLibraryActionBusy.value) return;
  isLibraryActionBusy.value = true;
  try {
    if (isLiveGame.value) {
      const succeeded = await submitLiveAction({
        type: "library-look",
        method: pendingAction.method,
        cards: pendingAction.cards.map(({ gameId, destination: cardDestination }) => ({
          gameId,
          destination: cardDestination
        }))
      });
      if (!succeeded) return;
    } else {
      const lookedAt = library.value.slice(-pendingAction.cards.length).reverse();
      if (lookedAt.some((card, index) => card.gameId !== pendingAction.cards[index].gameId)) {
        opponentError.value = "The library changed. Please start the action again.";
        return;
      }
      library.value.splice(-lookedAt.length, lookedAt.length);
      const cardsToTop = [];
      const cardsToBottom = [];
      for (const card of pendingAction.cards) {
        if (card.destination === "top") cardsToTop.push(card);
        else if (card.destination === "bottom") cardsToBottom.push(card);
        else {
          moveLocalCardToZone(card, "graveyard", "library");
          cardsInZones.value.push(card);
        }
      }
      library.value.push(...cardsToTop.reverse());
      library.value.unshift(...cardsToBottom.reverse());
    }
    pendingLibraryAction.value = null;
    libraryActionDialog.value?.close();
  } finally {
    isLibraryActionBusy.value = false;
  }
}

function cancelLibraryAction() {
  if (isLibraryActionBusy.value) return;
  pendingLibraryAction.value = null;
  libraryActionDialog.value?.close();
}

function closeCardActionMenu(event) {
  const details = event.currentTarget.closest("details");
  if (!details) return;
  if (event.type === "click" && event.target.closest?.(".counter-form, .counter-list, .damage-allocation")) return;
  if (event.type === "click" &&
    (event.target.closest?.("summary") || !event.target.closest?.("button"))) return;
  details.open = false;
}

function handleCardAction(card, event) {
  const action = event.target.value;
  event.target.value = "";
  if (!action) return;

  if (action === "explain") {
    explainCard(card, event);
  } else if (action === "activate") {
    activateAbility(card);
    closeCardActionMenu(event);
  } else if (action === "group") {
    selectCardForGrouping(card, event);
  } else if (action === "ungroup") {
    ungroupCard(card, event);
  }
}

onBeforeUnmount(() => {
  multiplayerSocket.value?.disconnect();
  if (priorityCountdownInterval) clearInterval(priorityCountdownInterval);
  if (lifeHistoryTimer) clearTimeout(lifeHistoryTimer);
});

function selectOpponentDeck(deckId) {
  if (deckId && deckId === selectedLocalDeckId.value) {
    opponentError.value = "Each player must choose a different deck.";
    return;
  }
  selectedOpponentDeckId.value = deckId;
  opponentDeck.value = null;
  opponentLibrary.value = [];
  opponentCommanderTax.value = 0;
  removePlayerCards("opponent");
  isLoadingOpponentDeck.value = false;
  opponentError.value = "";
  resetLocalHistory();
}

function chooseOpponentDeck(deckId, event) {
  selectOpponentDeck(deckId);
  event.currentTarget.closest("details").open = false;
}

async function loadOpponentDeck() {
  const deckId = selectedOpponentDeckId.value;
  const deckOption = playtestDecks.value.find((option) => option.id === deckId);
  if (!deckId || !deckOption?.ownerId) {
    opponentError.value = "Choose an available deck.";
    return;
  }

  isLoadingOpponentDeck.value = true;
  opponentError.value = "";
  try {
    const deck = await getPlayerDeck(deckOption.ownerId, deckId);
    if (selectedOpponentDeckId.value !== deckId) return;
    opponentDeck.value = deck;
    const deckState = createDeckState(deck.cards, "opponent");
    opponentLibrary.value = deckState.library;
    cardsInZones.value.push(...deckState.commanderCards);
    if (deckState.commanderCards.length) setLocalFormat("commander");
    resetLocalHistory();
  } catch (caught) {
    if (selectedOpponentDeckId.value === deckId) {
      opponentError.value = `Couldn't load this deck: ${caught.message}`;
    }
  } finally {
    if (selectedOpponentDeckId.value === deckId) {
      isLoadingOpponentDeck.value = false;
    }
  }
}

function displayedFace(card) {
  const face = card.faces?.[card.faceIndex || 0];
  if (face) {
    return {
      ...face,
      imageUrl: face.imageUrl || card.imageUrl,
      power: face.power ?? card.power,
      toughness: face.toughness ?? card.toughness,
      defense: face.defense ?? card.defense
    };
  }
  return {
    name: card.name,
    imageUrl: card.imageUrl,
    typeLine: card.typeLine,
    oracleText: card.oracleText,
    power: card.power,
    toughness: card.toughness,
    defense: card.defense
  };
}

function adjustedStat(card, stat) {
  const baseCounterName = stat === "power" ? "Power" : "Toughness";
  const otherCounterName = stat === "power" ? "Toughness" : "Power";
  const standardCounters = (card.counters || []).filter((counter) =>
    (counter.kind || "standard") === "standard"
  );
  const baseCounter = standardCounters.find((counter) => counter.name === baseCounterName);
  const otherCounter = standardCounters.find((counter) => counter.name === otherCounterName);
  const value = baseCounter ? baseCounter.count : otherCounter ? 0 : displayedFace(card)[stat];
  const textValue = value === null || value === undefined ? "" : String(value);
  if (!/^-?\d+$/.test(textValue)) return value ?? null;
  const statIndex = stat === "power" ? 1 : 2;
  const counterModifier = (card.counters || []).reduce((total, counter) => {
    if (counter.kind === "keyword" || counter.name === "Power" || counter.name === "Toughness") return total;
    const match = /^([+-]?\d+)\/([+-]?\d+)$/.exec(counter.name || "");
    return match ? total + Number(match[statIndex]) * counter.count : total;
  }, 0);
  return String(Number(textValue) + counterModifier);
}

function currentPower(card) {
  const value = adjustedStat(card, "power");
  if (value === null) return null;
  return /^-?\d+$/.test(value) ? Number(value) : null;
}

function currentToughness(card) {
  const value = adjustedStat(card, "toughness");
  if (value === null) return null;
  return /^-?\d+$/.test(value) ? Number(value) : null;
}

function currentStats(card) {
  const power = currentPower(card);
  const toughness = currentToughness(card);
  if (power === null || toughness === null) {
    const face = displayedFace(card);
    return face.power !== null && face.power !== undefined && face.toughness !== null && face.toughness !== undefined
      ? `${face.power}/${face.toughness}`
      : "";
  }
  return `${power}/${toughness - (card.markedDamage || 0)}`;
}

function isPowerToughnessCounter(counter) {
  return (counter.kind || "standard") === "standard" &&
    ["Power", "Toughness"].includes(counter.name);
}

function displayedCounters(card) {
  return card.counters.filter((counter) =>
    counter.name.toLowerCase() !== "loyalty" &&
    !(counter.name.toLowerCase() === "defense" && (counter.kind || "standard") === "standard") &&
    !(card.faceDown && isSummoningSicknessCounter(counter)) &&
    !isPowerToughnessCounter(counter)
  );
}

function hasPowerToughnessCounters(card) {
  return card.counters.some(isPowerToughnessCounter);
}

function loyaltyCounterCount(card) {
  return (card.counters || []).find((counter) => counter.name.toLowerCase() === "loyalty")?.count || 0;
}

function battleDefenseCounterCount(card) {
  if (!isBattleCard(card)) return null;
  const counter = (card.counters || []).find((item) => item.name.toLowerCase() === "defense" &&
    (item.kind || "standard") === "standard");
  if (counter) return counter.count;
  const defense = String(card.defense ?? "");
  return /^\d+$/.test(defense) ? Number(defense) : null;
}

function combatCreature(card) {
  return /\bCreature\b/i.test(card.typeLine || "") && !card.faceDown;
}

function displayedEntries(zone) {
  if (!isCombatZone(zone.key)) return zone.entries;
  const attackerOrder = new Map(cardsInZones.value
    .filter((card) => isCombatZone(card.zone) && sideOfCard(card) === activeCombatOwner.value)
    .map((card, index) => [card.gameId, index]));
  return [...zone.entries].sort((first, second) => {
    const firstCard = first.mainCard;
    const secondCard = second.mainCard;
    const firstIndex = attackerOrder.get(firstCard.blockedAttackerId || firstCard.gameId) ?? Number.MAX_SAFE_INTEGER;
    const secondIndex = attackerOrder.get(secondCard.blockedAttackerId || secondCard.gameId) ?? Number.MAX_SAFE_INTEGER;
    return firstIndex - secondIndex;
  });
}

function combatRoleLabel(card) {
  if (card.blockedAttackerId) {
    const attacker = cardsInZones.value.find((item) => item.gameId === card.blockedAttackerId);
    return attacker ? `Blocking ${attacker.name}` : "Blocking";
  }
  if (!card.attackTargetId) return "";
  const assigned = card.damageAssignment ? ` · ${card.damageAssignment.targetAmount} damage` : "";
  return `Attacking ${attackTargetLabel(card)}${assigned}`;
}

function combatDetailsAttacker(card) {
  if (!card || card.faceDown || !isCombatZone(card.zone)) return null;
  if (card.blockedAttackerId) {
    return cardsInZones.value.find((item) => item.gameId === card.blockedAttackerId) || null;
  }
  return card.attackTargetId ? card : null;
}

function assignedDamageToBlocker(attacker, blocker) {
  return attacker.damageAssignment?.blockers?.find((assignment) => assignment.gameId === blocker.gameId)?.amount ?? 0;
}

const focusedCombatAttacker = computed(() => combatDetailsAttacker(focusedCard.value));

function combatLinkStyle(card) {
  const linkedId = card.blockedAttackerId || card.gameId;
  let hash = 0;
  for (const character of linkedId) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return { "--combat-accent": `hsl(${hash % 360} 64% 72%)` };
}

function opposingOwner(card) {
  return sideOfCard(card) === "local" ? "opponent" : "local";
}

function sideOfCard(card) {
  return card.zone?.startsWith("opponent-") ? "opponent" : "local";
}

function combatAttackersFor(blocker) {
  return cardsInZones.value.filter((card) => isCombatZone(card.zone) && sideOfCard(card) === activeCombatOwner.value &&
    sideOfCard(card) !== sideOfCard(blocker) && combatCreature(card));
}

function blockersFor(attacker) {
  return cardsInZones.value.filter((card) => isCombatZone(card.zone) &&
    card.blockedAttackerId === attacker.gameId);
}

function attackTargetOptions(attacker) {
  const targetOwner = opposingOwner(attacker);
  const targetPlayerId = isLiveGame.value
    ? (targetOwner === "local" ? liveOwnPlayer.value?.id : liveOpponent.value?.id)
    : targetOwner;
  const options = targetPlayerId
    ? [{ id: `player:${targetPlayerId}`, label: targetOwner === "local" ? "You" : "Opponent" }]
    : [];
  for (const card of cardsInZones.value) {
    const isTargetablePlaneswalker = sideOfCard(card) === targetOwner &&
      /\bPlaneswalker\b/i.test(card.typeLine || "");
    const isTargetableBattle = isBattleCard(card) && card.defenderId === targetPlayerId;
    if (isPlayArea(card.zone) && !card.faceDown && (isTargetablePlaneswalker || isTargetableBattle)) {
      options.push({ id: card.gameId, label: card.name });
    }
  }
  return options;
}

function battleDefenderOptions(battle) {
  const battleOwner = battle.zone === "stack" ? battle.owner : sideOfCard(battle);
  const defenderOwner = battleOwner === "local" ? "opponent" : "local";
  const defenderId = isLiveGame.value
    ? (defenderOwner === "local" ? liveOwnPlayer.value?.id : liveOpponent.value?.id)
    : defenderOwner;
  return defenderId ? [{
    id: defenderId,
    label: defenderOwner === "local" ? "You" : liveOpponent.value?.username || "Opponent"
  }] : [];
}

function battleDefenderLabel(battle) {
  if (!battle.defenderId) return "No defender chosen";
  if (!isLiveGame.value) return battle.defenderId === "local" ? "You" : "Opponent";
  return battle.defenderId === liveOwnPlayer.value?.id ? "You" : liveOpponent.value?.username || "Opponent";
}

function setBattleDefender(battle, defenderId) {
  if (!isBattleCard(battle) || (defenderId && !battleDefenderOptions(battle).some((option) => option.id === defenderId))) {
    combatError.value = "Choose an opposing player to defend this Battle.";
    return;
  }
  if (isLiveGame.value) {
    submitLiveAction({ type: "battle-defender", gameId: battle.gameId, defenderId });
    return;
  }
  battle.defenderId = defenderId || null;
  combatError.value = "";
}

function stackTargetOptions(stackCard) {
  const ownPlayerId = isLiveGame.value ? liveOwnPlayer.value?.id : "local";
  const opponentPlayerId = isLiveGame.value ? liveOpponent.value?.id : "opponent";
  const options = [
    ...(ownPlayerId ? [{ id: `player:${ownPlayerId}`, label: "You (player)" }] : []),
    ...(opponentPlayerId ? [{ id: `player:${opponentPlayerId}`, label: `${liveOpponent.value?.username || "Opponent"} (player)` }] : [])
  ];
  for (const card of cardsInZones.value) {
    if (card.gameId !== stackCard.gameId && isPlayArea(card.zone) && !card.faceDown &&
      /\b(?:Artifact|Battle|Creature|Enchantment|Land|Planeswalker)\b/i.test(card.typeLine || "")) {
      options.push({ id: card.gameId, label: `${card.name} — ${card.typeLine}` });
    }
  }
  return options;
}

function setStackTarget(card, targetId) {
  if (isLiveGame.value) {
    submitLiveAction({ type: "stack-target", gameId: card.gameId, targetId });
    return;
  }
  card.stackTargetId = targetId || null;
}

function stackTargetLabel(card) {
  const targetId = card.stackTargetId;
  if (!targetId) return "No target";
  if (targetId.startsWith("player:")) {
    const playerId = targetId.slice("player:".length);
    if (!isLiveGame.value) return playerId === "local" ? "You" : "Opponent";
    return playerId === liveOwnPlayer.value?.id ? "You" : liveOpponent.value?.username || "Opponent";
  }
  return cardsInZones.value.find((target) => target.gameId === targetId)?.name || "Permanent";
}

function activateAbility(card) {
  if (!isPlayArea(card.zone) || card.faceDown || !hasOracleText(card)) return;
  if (isLiveGame.value) {
    submitLiveAction({ type: "activate-ability", gameId: card.gameId });
    return;
  }
  const ability = createGameCard({
    ...card,
    name: `${card.name} - Ability`,
    typeLine: "Ability"
  }, card.owner);
  ability.zone = "stack";
  ability.isAbility = true;
  ability.abilitySourceId = card.gameId;
  ability.groupId = null;
  ability.groupOrder = null;
  ability.position = null;
  ability.stackOrder = ++nextStackOrder;
  cardsInZones.value.push(ability);
}

function resolveStackAbility(card) {
  if (!card.isAbility || stackCards.value[stackCards.value.length - 1] !== card) return;
  if (isLiveGame.value) {
    submitLiveAction({ type: "resolve-ability", gameId: card.gameId });
    return;
  }
  cardsInZones.value.splice(cardsInZones.value.indexOf(card), 1);
}

function attackTargetLabel(attacker) {
  const targetId = attacker.attackTargetId;
  if (!targetId) return "No target";
  if (targetId.startsWith("player:")) {
    const playerId = targetId.slice("player:".length);
    if (isLiveGame.value) {
      return playerId === liveOwnPlayer.value?.id ? "You" : liveOpponent.value?.username || "Opponent";
    }
    return playerId === "local" ? "You" : "Opponent";
  }
  return cardsInZones.value.find((card) => card.gameId === targetId)?.name || "Planeswalker";
}

function damageDraftFor(attacker) {
  const draft = damageDrafts.value[attacker.gameId] || {
    targetAmount: attacker.damageAssignment?.targetAmount || 0,
    blockers: {}
  };
  for (const blocker of blockersFor(attacker)) {
    if (draft.blockers[blocker.gameId] === undefined) {
      draft.blockers[blocker.gameId] = attacker.damageAssignment?.blockers
        ?.find((assignment) => assignment.gameId === blocker.gameId)?.amount || 0;
    }
  }
  damageDrafts.value[attacker.gameId] = draft;
  return draft;
}

function clearLocalCombatLinks(card) {
  if (card.blockedAttackerId) {
    const attacker = cardsInZones.value.find((item) => item.gameId === card.blockedAttackerId);
    if (attacker) {
      attacker.damageAssignment = null;
      delete damageDrafts.value[attacker.gameId];
    }
  }
  for (const other of cardsInZones.value) {
    if (other.gameId === card.gameId) continue;
    if (other.blockedAttackerId === card.gameId) other.blockedAttackerId = null;
    if (other.attackTargetId === card.gameId) {
      other.attackTargetId = null;
      other.damageAssignment = null;
      delete damageDrafts.value[other.gameId];
    }
  }
  delete damageDrafts.value[card.gameId];
  card.attackTargetId = null;
  card.blockedAttackerId = null;
  card.damageAssignment = null;
}

function clearCombatDraftsForCard(card) {
  delete damageDrafts.value[card.gameId];
  if (card.blockedAttackerId) delete damageDrafts.value[card.blockedAttackerId];
  for (const other of cardsInZones.value) {
    if (other.blockedAttackerId === card.gameId || other.attackTargetId === card.gameId) {
      delete damageDrafts.value[other.gameId];
    }
  }
}

function resetLocalCombatDamage() {
  for (const card of cardsInZones.value) {
    card.attackTargetId = null;
    card.blockedAttackerId = null;
    card.damageAssignment = null;
    card.markedDamage = 0;
  }
  damageDrafts.value = {};
}

function setCombatTarget(attacker, targetId) {
  delete damageDrafts.value[attacker.gameId];
  if (isLiveGame.value) {
    submitLiveAction({ type: "combat-target", gameId: attacker.gameId, targetId });
    return;
  }
  attacker.attackTargetId = targetId;
  attacker.damageAssignment = null;
  combatError.value = "";
}

function setCombatBlock(blocker, attackerId) {
  if (blocker.blockedAttackerId) delete damageDrafts.value[blocker.blockedAttackerId];
  if (attackerId) delete damageDrafts.value[attackerId];
  if (isLiveGame.value) {
    submitLiveAction({
      type: attackerId ? "combat-block" : "combat-unblock",
      gameId: blocker.gameId,
      ...(attackerId ? { attackerId } : {})
    });
    return;
  }
  if (blocker.blockedAttackerId) {
    const previousAttacker = cardsInZones.value.find((card) => card.gameId === blocker.blockedAttackerId);
    if (previousAttacker) previousAttacker.damageAssignment = null;
  }
  blocker.blockedAttackerId = attackerId || null;
  const attacker = cardsInZones.value.find((card) => card.gameId === attackerId);
  if (attacker) attacker.damageAssignment = null;
  combatError.value = "";
}

function applyLocalLoyaltyDamage(card, amount) {
  if (!amount) return;
  const counter = card.counters.find((item) => item.name.toLowerCase() === "loyalty");
  const startingLoyalty = Number.parseInt(card.loyalty, 10);
  const loyalty = counter?.count ?? (Number.isInteger(startingLoyalty) ? startingLoyalty : 0);
  const nextLoyalty = Math.max(0, loyalty - amount);
  if (counter) counter.count = nextLoyalty;
  else card.counters.push({ name: "Loyalty", kind: "standard", count: nextLoyalty });
}

function applyLocalBattleDamage(card, amount) {
  if (!amount) return;
  let counter = card.counters.find((item) => item.name.toLowerCase() === "defense" && (item.kind || "standard") === "standard");
  const printedDefense = String(card.defense ?? "");
  const defense = counter?.count ?? (/^\d+$/.test(printedDefense) ? Number(printedDefense) : 0);
  const nextDefense = Math.max(0, defense - amount);
  if (counter) counter.count = nextDefense;
  else card.counters.push({ name: "Defense", kind: "standard", count: nextDefense });
}

function applyLocalTargetDamage(targetId, amount) {
  if (!amount) return;
  if (targetId.startsWith("player:")) {
    const playerId = targetId.slice("player:".length);
    if (playerId === "local") {
      life.value -= amount;
      recordLifeChange(-amount);
    } else {
      opponentLife.value -= amount;
    }
    return;
  }
  const target = cardsInZones.value.find((card) => card.gameId === targetId);
  if (target) {
    if (/\bPlaneswalker\b/i.test(target.typeLine || "")) applyLocalLoyaltyDamage(target, amount);
    else if (isBattleCard(target)) applyLocalBattleDamage(target, amount);
  }
}

async function applyCombatDamage(attacker) {
  if (!attacker.attackTargetId) {
    combatError.value = "Choose an attack target before assigning damage.";
    return;
  }
  const draft = damageDraftFor(attacker);
  const blockers = blockersFor(attacker);
  const allocations = blockers.map((blocker) => ({
    gameId: blocker.gameId,
    amount: Number(draft.blockers[blocker.gameId])
  }));
  const targetAmount = Number(draft.targetAmount);
  if (!Number.isInteger(targetAmount) || targetAmount < 0 ||
    allocations.some((allocation) => !Number.isInteger(allocation.amount) || allocation.amount < 0)) {
    combatError.value = "Damage assignments must be nonnegative whole numbers.";
    return;
  }
  const total = targetAmount + allocations.reduce((sum, allocation) => sum + allocation.amount, 0);
  const power = currentPower(attacker);
  if (power === null) {
    combatError.value = "This creature has no numeric power for a damage assignment.";
    return;
  }
  if (total > power) {
    combatError.value = `Assigned damage (${total}) exceeds this creature's current power (${power}).`;
    return;
  }
  const assignment = { targetId: attacker.attackTargetId, targetAmount, blockers: allocations };
  if (isLiveGame.value) {
    const succeeded = await submitLiveAction({ type: "combat-damage", gameId: attacker.gameId, ...assignment });
    if (!succeeded) return;
  } else {
    applyLocalTargetDamage(assignment.targetId, targetAmount);
    for (const allocation of allocations) {
      const blocker = cardsInZones.value.find((card) => card.gameId === allocation.gameId);
      if (!blocker) continue;
      blocker.markedDamage += allocation.amount;
      const blockerPower = currentPower(blocker);
      if (blockerPower !== null) attacker.markedDamage += Math.max(0, blockerPower);
      blocker.zone = sideOfCard(blocker) === "opponent" ? "opponent-battlefield" : "battlefield";
      blocker.blockedAttackerId = null;
      blocker.damageAssignment = null;
      delete damageDrafts.value[blocker.gameId];
    }
    attacker.zone = sideOfCard(attacker) === "opponent" ? "opponent-battlefield" : "battlefield";
    attacker.attackTargetId = null;
    attacker.damageAssignment = null;
    delete damageDrafts.value[attacker.gameId];
  }
  combatError.value = "";
}

async function drawCard(destination = "hand", source = library, trackDraw = true) {
  if (isLiveGame.value) {
    if (source !== library) return;
    await submitLiveAction(destination === "graveyard"
      ? { type: "mill" }
      : { type: "draw", count: 1 });
    return;
  }
  const card = source.value.at(-1);
  if (!card) return;
  const drawnCards = getGroupMembers(card);
  for (const groupCard of drawnCards) {
    removeCardFromCollections(groupCard);
    moveLocalCardToZone(groupCard, destination, groupCard.zone || "library");
    cardsInZones.value.push(groupCard);
  }
  if (trackDraw && source === library && destination === "hand") {
    cardsDrawnThisTurn.value += drawnCards.length;
  }
}

async function drawStartingHand() {
  if (openingHandButtonDisabled.value || openingHandActionBusy.value || isUndoPending.value) return;
  if (isLiveGame.value) {
    openingHandActionBusy.value = true;
    try {
      await submitLiveAction({ type: "opening-hand" });
    } finally {
      openingHandActionBusy.value = false;
    }
    return;
  }
  let drawCount = 7;
  if (openingHandDrawn.value) {
    if (mulliganCount.value >= 6) return;
    const hand = cardsInZones.value.filter((card) => card.owner === "local" && card.zone === "hand");
    for (const card of hand) {
      moveLocalCardToZone(card, "library", card.zone);
      library.value.push(card);
    }
    shuffleCards(library.value);
    mulliganCount.value += 1;
    drawCount = Math.max(1, 7 - mulliganCount.value);
  } else {
    openingHandDrawn.value = true;
  }
  for (let count = 0; count < drawCount && library.value.length; count += 1) {
    drawCard("hand", library, false);
  }
}

async function keepStartingHand() {
  if (!hasDrawnOpeningHand.value || hasKeptOpeningHand.value ||
    openingHandActionBusy.value || isUndoPending.value) return;
  if (isLiveGame.value) {
    openingHandActionBusy.value = true;
    try {
      await submitLiveAction({ type: "keep-hand" });
    } finally {
      openingHandActionBusy.value = false;
    }
    return;
  }
  openingHandKept.value = true;
}

function millCard() {
  if (isLiveGame.value) {
    submitLiveAction({ type: "mill" });
    return;
  }
  drawCard("graveyard");
}

function shuffleLibrary(source = library) {
  if (isLiveGame.value) {
    if (source === library) submitLiveAction({ type: "shuffle" });
    return;
  }
  shuffleCards(source.value);
}

function shuffleOpponentLibrary() {
  if (isLiveGame.value) return;
  shuffleLibrary(opponentLibrary);
}

function shuffleCards(cards) {
  for (let index = cards.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [cards[index], cards[swapIndex]] = [cards[swapIndex], cards[index]];
  }
  return cards;
}

function drawOpponentCard() {
  if (isLiveGame.value) return;
  drawCard("opponent-hand", opponentLibrary);
}

function drawOpponentStartingHand() {
  if (isLiveGame.value) return;
  for (let count = 0; count < 7 && opponentLibrary.value.length; count += 1) {
    drawCard("opponent-hand", opponentLibrary, false);
  }
}

function millOpponentCard() {
  if (isLiveGame.value) return;
  drawCard("opponent-graveyard", opponentLibrary);
}

function moveCard(card, zone, position = null) {
  if (isCommandZone(card.zone) && isBattlefieldZone(zone)) {
    zone = "stack";
    position = null;
  }
  if (zone === "stack" && isHandZone(card.zone) && isBattleCard(card) && !card.defenderId) {
    combatError.value = "Choose a defender for this Battle before casting it.";
    return;
  }
  if (zone === "battlefield" && card.zone === "stack" && isBattleCard(card) && !card.defenderId) {
    combatError.value = "Choose a defender for this Battle before it resolves.";
    return;
  }
  if (!canMoveCardToZone(card, zone)) {
    combatError.value = isInstantOrSorcery(card)
      ? "Instants and sorceries cannot be moved to play areas."
      : isLandCard(card) && zone === "stack"
        ? "Lands are played directly to the battlefield."
        : isHandZone(card.zone) && zone === "combat"
          ? "Move cards from hand to the battlefield before combat."
        : "Cast this card to the stack before moving it to the battlefield.";
    return;
  }
  const groupCards = getGroupMembers(card);
  if (groupCards.some((member) => member.gameId === groupSelection.value)) groupSelection.value = null;
  if (isLiveGame.value) {
    const canMoveToGraveyard = zone === "graveyard" && card.zone !== "stack" && card.owner === "local" &&
      canMoveLiveCardsToGraveyard.value;
    if ((!canUseLiveGameActions.value && !canMoveToGraveyard) ||
      (card.owner !== "local" && card.zone !== "stack")) return;
    if (card.zone !== zone) {
      for (const member of groupCards) clearCombatDraftsForCard(member);
    }
    submitLiveAction({ type: "move", gameId: card.gameId, zone, ...(position ? { position } : {}) });
    return;
  }
  if (!cardsInZones.value.includes(card)) return;
  const invalidGroupMember = groupCards.find((member) => !canMoveCardToZone(member, zone));
  if (invalidGroupMember) {
    moveCard(invalidGroupMember, zone, position);
    return;
  }
  for (const movedCard of groupCards) {
    removeCardFromCollections(movedCard);
    if (movedCard.zone !== zone) clearLocalCombatLinks(movedCard);
    if (movedCard.isToken && !["battlefield", "combat", "opponent-battlefield", "opponent-combat"].includes(zone)) {
      removeCardFromGroup(movedCard);
      continue;
    }
    movedCard.stackOrder = zone === "stack" ? ++nextStackOrder : null;
    if (zone === "library") {
      moveLocalCardToZone(movedCard, zone, movedCard.zone);
      library.value.push(movedCard);
    } else {
      moveLocalCardToZone(movedCard, zone, movedCard.zone);
      if (position && ["battlefield", "opponent-battlefield"].includes(zone)) {
        movedCard.position = position;
      }
      cardsInZones.value.push(movedCard);
    }
  }
  if (!isBattlefieldZone(zone)) {
    for (const movedCard of groupCards) {
      movedCard.groupId = null;
      movedCard.groupOrder = null;
    }
  }
}

function getGroupMembers(card) {
  if (!card.groupId) return [card];
  return [cardsInZones.value, library.value, opponentLibrary.value]
    .flat()
    .filter((item) => item.groupId === card.groupId)
    .sort((first, second) => first.groupOrder - second.groupOrder);
}

function removeCardFromCollections(card) {
  for (const collection of [cardsInZones.value, library.value, opponentLibrary.value]) {
    const index = collection.indexOf(card);
    if (index >= 0) collection.splice(index, 1);
  }
}

function startCardDrag(card, event) {
  const canDrag = (canUseLiveGameActions.value ||
    (card.zone !== "stack" && card.owner === "local" && canMoveLiveCardsToGraveyard.value)) &&
    (!multiplayerMode.value || card.owner === "local" || card.zone === "stack");
  draggedCardId.value = canDrag ? card.gameId : null;
  draggedCardElement.value = canDrag ? event.currentTarget : null;
  const draggedGroup = event.currentTarget.closest(".card-group") || event.currentTarget;
  const bounds = draggedGroup.getBoundingClientRect();
  draggedCardOffset.value = canDrag ? {
    x: event.clientX - (bounds.left + bounds.width / 2),
    y: event.clientY - (bounds.top + bounds.height / 2)
  } : null;
}

function clearDraggedCard() {
  draggedCardId.value = null;
  draggedCardElement.value = null;
  draggedCardOffset.value = null;
}

function dropOnZone(zone, event) {
  const canMoveToGraveyard = zone === "graveyard" && canMoveLiveCardsToGraveyard.value;
  if (!canUseLiveGameActions.value && !canMoveToGraveyard) {
    clearDraggedCard();
    return;
  }
  const card = cardsInZones.value.find((item) => item.gameId === draggedCardId.value);
  if (card) {
    const position = event && isBattlefieldZone(zone) ? getBattlefieldDropPosition(event) : null;
    if (isPlayArea(zone) && isHandZone(card.zone)) {
      if (isInstantOrSorcery(card)) {
        combatError.value = "Instants and sorceries cannot be dropped in play areas. Cast them to the stack instead.";
      } else if (zone === "combat") {
        combatError.value = "Move cards from hand to the battlefield before combat.";
      } else if (!isLandCard(card)) {
        moveCard(card, "stack");
      } else {
        moveCard(card, zone, event && isBattlefieldZone(zone) ? getBattlefieldDropPosition(event) : null);
      }
    } else {
      moveCard(card, zone, position);
    }
  }
  clearDraggedCard();
}

function allowZoneDrop(zone, event) {
  if (!isCombatZone(zone)) event.preventDefault();
}

function handleZoneDrop(zone, event) {
  if (isCombatZone(zone)) return;
  event.preventDefault();
  dropOnZone(zone, event);
}

function getBattlefieldDropPosition(event) {
  const dropZone = event.currentTarget.closest(".game-zone, .opponent-zone");
  const surface = dropZone?.querySelector(".zone-cards, .opponent-zone-cards") || event.currentTarget.querySelector(".zone-cards, .opponent-zone-cards") || event.currentTarget;
  const bounds = surface.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return null;
  const draggedGroup = draggedCardElement.value?.closest(".card-group") || draggedCardElement.value;
  const draggedBounds = draggedGroup?.getBoundingClientRect();
  const targetGroup = surface.querySelector(".card-group");
  const targetBounds = targetGroup?.getBoundingClientRect();
  const cardWidth = Math.max(draggedBounds?.width || 0, targetBounds?.width || 0);
  const cardHeight = Math.max(draggedBounds?.height || 0, targetBounds?.height || 0);
  const clampCenter = (value, extent, cardExtent) => {
    const margin = Math.min(50, (cardExtent / (2 * extent)) * 100);
    if (margin >= 50) return 50;
    return Math.min(100 - margin, Math.max(margin, value));
  };
  const centerX = event.clientX - (draggedCardOffset.value?.x || 0);
  const centerY = event.clientY - (draggedCardOffset.value?.y || 0);
  const position = {
    x: Math.round(clampCenter(((centerX - bounds.left) / bounds.width) * 100, bounds.width, cardWidth) * 100) / 100,
    y: Math.round(clampCenter(((centerY - bounds.top) / bounds.height) * 100, bounds.height, cardHeight) * 100) / 100
  };
  return multiplayerMode.value && dropZone?.classList.contains("zone-opponent-battlefield")
    ? { x: 100 - position.x, y: 100 - position.y }
    : position;
}

function battlefieldEntryStyle(entry, index, mirrored = false) {
  const draggedPosition = battlefieldPointerDrag.value?.dragging &&
    entry.cards.some((card) => card.gameId === battlefieldPointerDrag.value.gameId)
    ? battlefieldPointerDrag.value.position
    : null;
  const position = draggedPosition || entry.mainCard.position || {
    x: 8 + (index % 6) * 16,
    y: 20 + Math.floor(index / 6) * 28
  };
  const displayPosition = mirrored
    ? { x: 100 - position.x, y: 100 - position.y }
    : position;
  return {
    position: "absolute",
    left: `${displayPosition.x}%`,
    top: `${displayPosition.y}%`,
    transform: "translate(-50%, -50%)"
  };
}

function dropOnCombat(event) {
  const card = cardsInZones.value.find((item) => item.gameId === draggedCardId.value);
  if (!card) {
    clearDraggedCard();
    return;
  }
  const isOpponentSide = card.zone?.startsWith("opponent-");
  dropOnZone(isOpponentSide ? "opponent-combat" : "combat", event);
}

function canPointerDragBattlefieldCard(card) {
  return ["battlefield", "opponent-battlefield"].includes(card.zone) &&
    canUseLiveGameActions.value && (!multiplayerMode.value || card.owner === "local");
}

function startBattlefieldPointerDrag(card, event) {
  if (event.pointerType === "mouse" || event.button !== 0 ||
    !canPointerDragBattlefieldCard(card) ||
    !event.target.closest?.(".game-card-face") ||
    event.target.closest?.("button:not(.game-card-face), summary, select, input, label")) return;

  const element = event.currentTarget;
  const group = element.closest(".card-group") || element;
  const bounds = group.getBoundingClientRect();
  battlefieldPointerDrag.value = {
    gameId: card.gameId,
    zone: card.zone,
    pointerId: event.pointerId,
    element,
    startX: event.clientX,
    startY: event.clientY,
    offset: {
      x: event.clientX - (bounds.left + bounds.width / 2),
      y: event.clientY - (bounds.top + bounds.height / 2)
    },
    dragging: false,
    position: card.position || null
  };
  element.setPointerCapture(event.pointerId);
}

function moveBattlefieldPointerDrag(event) {
  const drag = battlefieldPointerDrag.value;
  if (!drag || drag.pointerId !== event.pointerId) return;
  if (!drag.dragging && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 8) return;

  event.preventDefault();
  if (!drag.dragging) {
    draggedCardElement.value = drag.element;
    draggedCardOffset.value = drag.offset;
  }
  const position = getBattlefieldDropPosition(event);
  battlefieldPointerDrag.value = {
    ...drag,
    dragging: true,
    position: position || drag.position
  };
}

function finishBattlefieldPointerDrag(card, event) {
  const drag = battlefieldPointerDrag.value;
  if (!drag || drag.pointerId !== event.pointerId) return;
  if (drag.dragging && drag.position) {
    event.preventDefault();
    suppressedCardClick.value = { gameId: card.gameId, expiresAt: Date.now() + 500 };
    moveCard(card, drag.zone, drag.position);
  }
  battlefieldPointerDrag.value = null;
  clearDraggedCard();
}

function cancelBattlefieldPointerDrag(event) {
  if (battlefieldPointerDrag.value?.pointerId !== event.pointerId) return;
  battlefieldPointerDrag.value = null;
  clearDraggedCard();
}

function removeCardFromGroup(card) {
  if (!card.groupId) return;
  const groupId = card.groupId;
  card.groupId = null;
  card.groupOrder = null;
  const remainingCards = cardsInZones.value.filter((item) => item.groupId === groupId);
  if (remainingCards.length === 1) {
    remainingCards[0].groupId = null;
    remainingCards[0].groupOrder = null;
  }
}

function groupCards(firstId, secondId) {
  if (!firstId || firstId === secondId) return;
  const firstCard = cardsInZones.value.find((card) => card.gameId === firstId);
  const secondCard = cardsInZones.value.find((card) => card.gameId === secondId);
  if (!firstCard || !secondCard || !isBattlefieldZone(firstCard.zone) || !isBattlefieldZone(secondCard.zone)) {
    groupSelection.value = null;
    return;
  }
  if (isLiveGame.value) {
    if (firstCard.zone !== secondCard.zone) clearCombatDraftsForCard(firstCard);
    submitLiveAction({ type: "group", firstId, secondId });
    groupSelection.value = null;
    return;
  }
  if (firstCard.groupId && firstCard.groupId === secondCard.groupId && firstCard.zone === secondCard.zone) {
    groupSelection.value = null;
    return;
  }

  removeCardFromGroup(firstCard);
  if (firstCard.zone !== secondCard.zone) clearLocalCombatLinks(firstCard);
  moveLocalCardToZone(firstCard, secondCard.zone, firstCard.zone);
  let groupId = secondCard.groupId;
  if (!groupId) {
    groupId = `card-group-${nextCardGroupId++}`;
    secondCard.groupId = groupId;
    secondCard.groupOrder = 0;
  } else {
    const groupCards = cardsInZones.value.filter((card) => card.groupId === groupId);
    firstCard.groupOrder = Math.max(...groupCards.map((card) => card.groupOrder)) + 1;
  }
  firstCard.groupId = groupId;
  if (firstCard.groupOrder === null) firstCard.groupOrder = 1;
  groupSelection.value = null;
}

function selectCardForGrouping(card, event) {
  if (groupSelection.value === card.gameId) {
    groupSelection.value = null;
    event.currentTarget.closest("details").open = false;
    return;
  }
  if (!groupSelection.value) {
    groupSelection.value = card.gameId;
    event.currentTarget.closest("details").open = false;
    return;
  }
  groupCards(groupSelection.value, card.gameId);
  event.currentTarget.closest("details").open = false;
}

function dropOnCard(card, event) {
  if (!canUseLiveGameActions.value) {
    clearDraggedCard();
    return;
  }
  if (draggedCardId.value === card.gameId) {
    if (isBattlefieldZone(card.zone)) {
      dropOnZone(card.zone, event);
    } else {
      clearDraggedCard();
    }
    return;
  }
  if (card.zone === "stack") {
    dropOnZone("stack", event);
    return;
  }
  const draggedCard = cardsInZones.value.find((item) => item.gameId === draggedCardId.value);
  if (!draggedCard) {
    clearDraggedCard();
    return;
  }
  if (!isBattlefieldZone(card.zone) || !isBattlefieldZone(draggedCard.zone)) {
    dropOnZone(card.zone, event);
    return;
  }
  groupCards(draggedCardId.value, card.gameId);
  clearDraggedCard();
}

function ungroupCard(card, event) {
  if (isLiveGame.value) {
    submitLiveAction({ type: "ungroup", gameId: card.gameId });
    event.currentTarget.closest("details").open = false;
    return;
  }
  const groupMembers = getGroupMembers(card);
  if (groupMembers[0] === card) {
    for (const member of groupMembers) {
      member.groupId = null;
      member.groupOrder = null;
    }
  } else {
    removeCardFromGroup(card);
  }
  event.currentTarget.closest("details").open = false;
}

function clearFocusedCard(card) {
  if (pinnedCardId.value !== card.gameId && focusedCard.value?.gameId === card.gameId) {
    focusedCard.value = null;
  }
}

function hoverCard(card) {
  if (!pinnedCardId.value) focusedCard.value = card;
}

function inspectCard(card) {
  focusedCard.value = card;
  pinnedCardId.value = card.gameId;
}

function canTapCard(card) {
  return isPlayArea(card.zone) && canUseLiveGameActions.value && (!isLiveGame.value || card.owner === "local");
}

function handleCardClick(card) {
  if (suppressedCardClick.value?.gameId === card.gameId && suppressedCardClick.value.expiresAt >= Date.now()) {
    suppressedCardClick.value = null;
    return;
  }
  suppressedCardClick.value = null;
  if (newlyPlacedCardIds.value.has(card.gameId)) {
    const remainingCardIds = new Set(newlyPlacedCardIds.value);
    remainingCardIds.delete(card.gameId);
    newlyPlacedCardIds.value = remainingCardIds;
  }
  if (!canTapCard(card)) {
    inspectCard(card);
    return;
  }
  toggleTapped(card);
  pinnedCardId.value = null;
  focusedCard.value = card;
}

function closePreview() {
  focusedCard.value = null;
  pinnedCardId.value = null;
}

function counterNameFor(card) {
  if (card.counterDraft === "Keyword") {
    return card.counterNameDraft.trim();
  }
  if (card.counterDraft === "Custom") return card.counterNameDraft.trim();
  return standardCardCounterTypes.has(card.counterDraft) ? card.counterDraft : "";
}

function counterKindFor(card) {
  if (card.counterDraft === "Keyword") return "keyword";
  if (card.counterDraft === "Custom") return "custom";
  return "standard";
}

function addCounter(card) {
  if (!isPlayArea(card.zone)) return;
  const name = counterNameFor(card);
  if (!name) return;
  const kind = counterKindFor(card);
  if (isLiveGame.value) {
    delete damageDrafts.value[card.gameId];
    submitLiveAction({ type: "counter", gameId: card.gameId, name, kind, amount: 1 });
    card.counterDraft = "+1/+1";
    card.counterNameDraft = "";
    return;
  }
  const existing = card.counters.find((counter) => counter.name.toLowerCase() === name.toLowerCase() && (counter.kind || "standard") === kind);
  if (existing) {
    existing.count += 1;
  } else {
    card.counters.push({ name, kind, count: 1 });
  }
  card.counterNameDraft = "";
  delete damageDrafts.value[card.gameId];
  if (card.damageAssignment) {
    card.damageAssignment = null;
  }
}

function changeCounter(card, counter, amount) {
  if (!isPlayArea(card.zone)) return;
  if (counter.name.toLowerCase() === "defense" && (counter.kind || "standard") === "standard" &&
    counter.count + amount < 0) return;
  if (isLiveGame.value) {
    delete damageDrafts.value[card.gameId];
    submitLiveAction({ type: "counter", gameId: card.gameId, name: counter.name, kind: counter.kind || "standard", amount });
    return;
  }
  if (isSummoningSicknessCounter(counter)) {
    if (amount < 0) removeSummoningSicknessCounter(card);
    else addSummoningSicknessCounter(card);
  } else {
    counter.count += amount;
    if (counter.count <= 0 && counter.name.toLowerCase() !== "defense") {
      card.counters = card.counters.filter((item) => item !== counter);
    }
  }
  delete damageDrafts.value[card.gameId];
  if (card.damageAssignment) {
    card.damageAssignment = null;
  }
}

async function changeLife(amount) {
  if (isLiveGame.value) {
    await submitLiveAction({ type: "life", amount });
    return;
  }
  life.value += amount;
  recordLifeChange(amount);
}

function changePoison(owner, amount) {
  if (isLiveGame.value) {
    const player = owner === "local" ? liveOwnPlayer.value : liveOpponent.value;
    if (player) submitLiveAction({ type: "poison", playerId: player.id, amount });
    return;
  }
  const current = owner === "local" ? poison : opponentPoison;
  current.value = Math.max(0, current.value + amount);
}

function commanderTaxFor(owner) {
  if (isLiveGame.value) {
    const player = owner === "local" ? liveDisplayOwnPlayer.value : liveDisplayOpponent.value;
    return player?.commanderTax ?? 0;
  }
  return owner === "local" ? commanderTax.value : opponentCommanderTax.value;
}

function canChangeCommanderTax(owner) {
  return canUseLiveGameActions.value && (!isLiveGame.value || owner === "local");
}

function changeCommanderTax(owner, amount) {
  if (![-2, 2].includes(amount) || !canChangeCommanderTax(owner) ||
    commanderTaxFor(owner) + amount < 0) return;
  if (isLiveGame.value) {
    submitLiveAction({ type: "commander-tax", amount });
    return;
  }
  const tax = owner === "local" ? commanderTax : opponentCommanderTax;
  tax.value += amount;
}

function advanceLocalStep() {
  if (stackCards.value.length || localFlow.value.stepIndex >= turnSteps.length - 1) return;
  if (localFlow.value.stepIndex === 0) {
    const tappedPermanents = cardsInZones.value.filter((card) =>
      isPlayArea(card.zone) && card.tapped && sideOfCard(card) === localFlow.value.activePlayerId
    );
    if (tappedPermanents.length) {
      untapPromptCards.value = tappedPermanents;
      selectedUntapCardIds.value = tappedPermanents.map((card) => card.gameId);
      untapDialog.value?.showModal();
      return;
    }
  }
  continueLocalStep();
}

function continueLocalStep() {
  if (stackCards.value.length || localFlow.value.stepIndex >= turnSteps.length - 1) return;
  const stepIndex = localFlow.value.stepIndex + 1;
  localFlow.value = {
    ...localFlow.value,
    stepIndex,
    priorityPlayerId: turnSteps[stepIndex].hasPriority ? localFlow.value.activePlayerId : null
  };
}

function toggleUntapSelection(gameId) {
  selectedUntapCardIds.value = selectedUntapCardIds.value.includes(gameId)
    ? selectedUntapCardIds.value.filter((selectedId) => selectedId !== gameId)
    : [...selectedUntapCardIds.value, gameId];
}

function confirmUntapSelection() {
  const selectedIds = new Set(selectedUntapCardIds.value);
  for (const card of untapPromptCards.value) {
    if (selectedIds.has(card.gameId) && isPlayArea(card.zone) && card.tapped) card.tapped = false;
  }
  untapDialog.value?.close();
  untapPromptCards.value = [];
  selectedUntapCardIds.value = [];
  continueLocalStep();
}

function cancelUntapSelection() {
  untapDialog.value?.close();
  untapPromptCards.value = [];
  selectedUntapCardIds.value = [];
}

function passLocalPriority() {
  localFlow.value = passTurnFlowPriority(localFlow.value, turnSteps, stackCards.value.length > 0);
}

function endLocalTurn() {
  if (stackCards.value.length) return;
  const activePlayerId = localFlow.value.activePlayerId === "local" ? "opponent" : "local";
  for (const card of cardsInZones.value) {
    if (isCreatureCard(card) && sideOfCard(card) === activePlayerId) removeSummoningSicknessCounter(card);
  }
  localFlow.value = {
    activePlayerId,
    priorityPlayerId: null,
    turnNumber: localFlow.value.turnNumber + 1,
    stepIndex: 0
  };
  cardsDrawnThisTurn.value = 0;
  resetLocalCombatDamage();
}

function toggleTapped(card) {
  if (!isPlayArea(card.zone)) return;
  if (isLiveGame.value) {
    if (card.owner === "local") submitLiveAction({ type: "tap", gameId: card.gameId, tapped: !card.tapped });
    return;
  }
  card.tapped = !card.tapped;
}

function toggleFaceDown(card) {
  if (!isFaceDownZone(card.zone)) return;
  if (isLiveGame.value) {
    if (card.owner === "local") submitLiveAction({ type: "face-down", gameId: card.gameId, faceDown: !card.faceDown });
    return;
  }
  card.faceDown = !card.faceDown;
}

function changeFace(card, faceIndex) {
  if (!isPlayArea(card.zone) && !isHandZone(card.zone)) return;
  if (isLiveGame.value) {
    if (card.owner === "local") {
      delete damageDrafts.value[card.gameId];
      submitLiveAction({ type: "face", gameId: card.gameId, faceIndex });
    }
    return;
  }
  if (card.faceIndex !== faceIndex) {
    delete damageDrafts.value[card.gameId];
    if (card.damageAssignment) {
      card.damageAssignment = null;
    }
  }
  card.faceIndex = faceIndex;
}

function setLocalFormat(nextFormat) {
  format.value = nextFormat;
  const startingLife = nextFormat === "commander" ? 40 : 20;
  life.value = startingLife;
  opponentLife.value = startingLife;
}
</script>

<template>
  <div class="playtest-shell">
    <div class="playtest-floating">
      <button class="back-to-deck" type="button" @click="exitPlaytest">← Deck builder</button>
      <button v-if="!multiplayerRoom" class="back-to-deck" type="button" :disabled="!isAuthenticated" @click="openOnlinePlaytest()">
        {{ !isAuthenticated ? "Sign in to play online" : "Play online" }}
      </button>
      <div class="playtest-title">
        <span>{{ isLiveGame ? "ONLINE PLAYTEST · LIVE" : "LOCAL PLAYTEST · LOCAL ONLY" }}</span>
        <strong>{{ localDeck?.name || "No local deck loaded" }}</strong>
      </div>
    </div>
    <div class="playtest-header-actions">
      <div v-if="isLiveGame && liveDisplayFlow" class="turn-flow" role="group" aria-label="Game turn flow">
        <div class="turn-flow-status" aria-live="polite">
          <span>{{ liveDisplayFlow.started ? `TURN ${liveDisplayFlow.turnNumber} · ${liveDisplayFlowPlayer?.username || "Player"}` : "MULLIGAN" }}</span>
          <div class="turn-flow-status-message">
            <strong>
              {{ !liveDisplayFlow.started
                ? liveDisplayOwnPlayer?.openingHandKept
                  ? "Waiting for your opponent to keep their hand"
                  : "Draw and keep your opening hand"
                : liveDisplayFlow.hasPriority
                  ? `${liveDisplayFlow.phase} · ${liveDisplayFlow.step}${liveDisplayFlow.priorityKind === "stack" ? " · Stack response" : ""} · ${liveDisplayPriorityPlayer?.isSelf
                    ? `Your priority${liveDisplayFlow.priorityDeadlineAt && priorityCountdownVisible ? ` · Auto-pass in ${prioritySecondsRemaining}s` : ""}`
                    : `${liveDisplayPriorityPlayer?.username || "Opponent"} has priority${liveDisplayFlow.priorityDeadlineAt
                      ? (priorityCountdownVisible ? ` · Auto-pass in ${prioritySecondsRemaining}s` : "")
                      : " · Priority held"}`}`
                  : `${liveDisplayFlow.phase} · ${liveDisplayFlow.step} · ${liveDisplayFlowPlayer?.isSelf
                    ? "Your turn"
                    : `Waiting for ${liveDisplayFlowPlayer?.username || "opponent"} to advance`}` }}
            </strong>
            <span
              v-if="canPassLivePriority && liveGameFlow.priorityDeadlineAt && priorityCountdownVisible"
              class="priority-timer"
              :style="{ '--priority-progress': priorityTimeProgress }"
              role="img"
              :aria-label="`Priority window: ${prioritySecondsRemaining} seconds remaining`"
            ></span>
          </div>
        </div>
        <div class="turn-flow-actions">
          <button
            v-if="liveGameFlow.started && liveGameFlow.hasPriority"
            type="button"
            :disabled="!canPassLivePriority || isLiveFlowBusy || isUndoPending"
            @click="submitLiveFlowAction('flow-pass-priority')"
          >
            Pass priority
          </button>
          <button
            v-else-if="liveGameFlow.started && liveGameFlow.canAdvance"
            type="button"
            :disabled="!canControlLiveFlow || isLiveFlowBusy || isUndoPending"
            @click="submitLiveFlowAction('flow-advance')"
          >
            Next step
          </button>
          <button
            v-if="canPassLivePriority && liveGameFlow.priorityDeadlineAt && (liveGameFlow.priorityPlayerId !== liveGameFlow.activePlayerId || liveGameFlow.priorityKind === 'stack')"
            type="button"
            :disabled="(liveGameFlow.priorityHeld && liveGameFlow.priorityKind !== 'stack') || isLiveFlowBusy || isUndoPending"
            @click="submitLiveFlowAction('flow-hold-priority')"
          >
            Hold priority
          </button>
          <button
            type="button"
            :disabled="!canEndLiveTurn || isLiveFlowBusy || isUndoPending"
            @click="submitLiveFlowAction('flow-end-turn')"
          >
            End turn
          </button>
        </div>
      </div>
      <div v-if="!isLiveGame" class="turn-flow" role="group" aria-label="Local game turn flow">
        <div class="turn-flow-status" aria-live="polite">
          <span>TURN {{ localFlow.turnNumber }} · {{ localActivePlayerName }}</span>
          <div class="turn-flow-status-message">
            <strong>{{ localDisplayFlow.phase }} · {{ localDisplayFlow.step }} · {{ localDisplayFlow.hasPriority ? `${localPriorityPlayerName} has priority` : "No priority" }}</strong>
          </div>
        </div>
        <div class="turn-flow-actions">
          <button v-if="localDisplayFlow.hasPriority" type="button" @click="passLocalPriority">Pass priority</button>
          <button v-if="localFlow.stepIndex < turnSteps.length - 1" type="button" :disabled="stackCards.length > 0" @click="advanceLocalStep">Next step</button>
          <button type="button" :disabled="stackCards.length > 0" @click="endLocalTurn">End turn</button>
        </div>
      </div>
    </div>
    <p v-if="combatError" class="combat-error" role="alert">{{ combatError }}</p>
    <p v-if="selectedGroupCard" class="sr-only" role="status">
      {{ selectedGroupCard.name }} selected. Choose another card's group action, or cancel from this card's action menu.
    </p>

    <main class="game-table" :class="{ 'commander-format': showCommanderZones }">
      <section class="opponent-half" aria-label="Remote player area">
        <div class="opponent-heading" :class="{ 'multiplayer-heading': multiplayerMode }">
          <div v-if="!multiplayerMode" class="opponent-controls">
            <div v-if="!isLiveGame" class="history-toolbar" role="group" aria-label="Local game history">
              <button type="button" :disabled="!localUndoAvailable" @click="undoLocalActions()">Undo</button>
              <button type="button" :disabled="!localRedoAvailable" @click="redoLocalAction">Redo</button>
              <span>{{ localHistory.index }} actions · {{ localHistory.entries.length - 1 - localHistory.index }} redo</span>
            </div>
            <details class="opponent-deck-picker">
              <summary aria-label="Choose opponent deck">
                {{ selectedOpponentDeck ? `${selectedOpponentDeck.name} · ${selectedOpponentDeck.ownerUsername}` : !isAuthenticated ? "Sign in to load decks" : isLoadingOpponentDecks ? "Loading decks…" : filteredPlaytestDecks.length ? "Choose a deck…" : playtestDecks.length ? `No ${format} decks available` : "No decks available" }}
              </summary>
              <div class="opponent-deck-picker-menu">
                <input
                  v-model="deckFilter"
                  type="search"
                  aria-label="Filter available decks by name or player"
                  placeholder="Filter decks…"
                  :disabled="!isAuthenticated || isLoadingOpponentDecks"
                />
                <div v-if="filteredPlaytestDecks.length" class="opponent-deck-picker-options" role="listbox" aria-label="Available decks">
                  <button
                    v-for="deckOption in filteredPlaytestDecks"
                    :key="deckOption.id"
                    type="button"
                    role="option"
                    :aria-selected="deckOption.id === selectedOpponentDeckId"
                    :disabled="deckOption.id === selectedLocalDeckId"
                    @click="chooseOpponentDeck(deckOption.id, $event)"
                  >
                    {{ deckOption.name }} · {{ deckOption.ownerUsername }}
                  </button>
                </div>
                <p v-else>{{ deckFilter ? "No decks match your filter and format" : playtestDecks.length ? `No ${format} decks available` : "No decks available" }}</p>
              </div>
            </details>
            <button
              type="button"
              :disabled="!selectedOpponentDeckId || isLoadingOpponentDeck || opponentDeck?.id === selectedOpponentDeckId"
              @click="loadOpponentDeck"
            >
              {{ isLoadingOpponentDeck ? "Loading…" : opponentDeck?.id === selectedOpponentDeckId ? "Loaded" : "Load deck" }}
            </button>
          </div>
          <div v-else class="opponent-controls">
            <span v-if="multiplayerRoom">Room {{ multiplayerRoom.code }}</span>
            <span v-else>{{ isLiveConnected ? "Connect to a room" : "Connecting…" }}</span>
            <div v-if="multiplayerRoom && isLiveGame" class="live-rewind-controls" role="group" aria-label="Game rewind">
              <template v-if="isUndoPending">
                <span>
                  {{ canRespondToUndo
                    ? `${liveUndo.pending.requesterName} requests rewinding ${liveUndo.pending.actionCount} actions. Preview shown.`
                    : `Waiting for the opponent to confirm rewinding ${liveUndo.pending.actionCount} actions. Preview shown.` }}
                </span>
                <template v-if="canRespondToUndo">
                  <button type="button" :disabled="isUndoBusy" @click="respondToLiveUndo(true)">Accept</button>
                  <button type="button" :disabled="isUndoBusy" @click="respondToLiveUndo(false)">Reject</button>
                </template>
              </template>
              <template v-else-if="canRequestUndo">
                <button
                  type="button"
                  :disabled="isUndoBusy || undoActionCount >= liveUndo.available"
                  :aria-label="`Preview one more action rewound (${undoActionCount + 1} total)`"
                  @click="stageLiveUndo(1)"
                >Rewind</button>
                <button
                  type="button"
                  :disabled="isUndoBusy || !undoActionCount"
                  :aria-label="`Preview one fewer action rewound (${Math.max(0, undoActionCount - 1)} total)`"
                  @click="stageLiveUndo(-1)"
                >Forward</button>
                <span>{{ undoActionCount }} selected{{ undoActionCount ? " · previewing" : "" }}</span>
                <button
                  type="button"
                  :disabled="isUndoBusy || !undoActionCount"
                  @click="requestLiveUndo"
                >Request</button>
              </template>
              <span v-else>{{ liveUndo?.available ? "Active player can rewind." : "No rewind available." }}</span>
            </div>
          </div>
          <div v-if="multiplayerMode" class="format-info" aria-label="Game format">
            <span class="format-label">FORMAT</span>
            <span>{{ (multiplayerRoom?.format || format) === "commander" ? "Commander" : "Constructed" }}</span>
          </div>
          <div v-else class="format-info" aria-label="Game format">
            <span class="format-label">FORMAT</span>
            <span>{{ format === "commander" ? "Commander" : "Constructed" }}</span>
          </div>
          <span v-if="opponentError" class="opponent-error" role="alert">{{ opponentError }}</span>
        </div>

        <div class="opponent-board">
          <section class="opponent-library" aria-label="Opponent library hidden">
            <div class="opponent-card-back" aria-hidden="true">✳</div>
            <span>{{ opponentDeck ? opponentDeck.name : "Library · hidden" }}</span>
            <span v-if="opponentDeck" class="opponent-library-count">{{ opponentLibrary.length }} cards {{ multiplayerMode ? "in library" : "loaded" }}</span>
            <div v-if="!multiplayerMode" class="library-actions opponent-library-actions">
              <button type="button" :disabled="!opponentLibrary.length" @click="drawOpponentCard()">Draw</button>
              <button type="button" :disabled="!opponentLibrary.length" @click="drawOpponentStartingHand()">Draw 7</button>
              <button type="button" :disabled="!opponentLibrary.length" @click="millOpponentCard()">Mill</button>
              <button type="button" :disabled="opponentLibrary.length < 2" @click="shuffleOpponentLibrary">Shuffle</button>
            </div>
            <div class="opponent-life" aria-label="Opponent life total">
              {{ opponentLife ?? "—" }} <span>LIFE</span>
            </div>
            <div class="poison-tracker" aria-label="Opponent poison counters">
              <button type="button" aria-label="Remove one opponent poison counter" :disabled="opponentPoison === 0 || !canUseLiveGameActions" @click="changePoison('opponent', -1)">−</button>
              <span>{{ opponentPoison }} POISON</span>
              <button type="button" aria-label="Add one opponent poison counter" :disabled="!canUseLiveGameActions" @click="changePoison('opponent', 1)">+</button>
            </div>
          </section>

          <section
            v-for="zone in opponentZones"
            :key="zone.key"
            class="opponent-zone"
            :class="[`zone-${zone.key}`, { 'is-positioned-battlefield': zone.key === 'opponent-battlefield' }]"
            :aria-label="zone.label"
            @dragover="allowZoneDrop(zone.key, $event)"
            @drop="handleZoneDrop(zone.key, $event)"
          >
            <div v-if="zone.key !== 'opponent-combat'" class="zone-label">
              <h3>{{ zone.label.replace("Opponent ", "") }}</h3>
              <div class="zone-label-actions">
                <div v-if="zone.key === 'opponent-command'" class="commander-tax" role="group" aria-label="Opponent commander tax">
                  <button type="button" aria-label="Subtract one commander tax increment" :disabled="!canChangeCommanderTax('opponent') || commanderTaxFor('opponent') < 2" @click="changeCommanderTax('opponent', -2)">−</button>
                  <span class="commander-tax-value" :aria-label="`Opponent commander tax: ${commanderTaxFor('opponent')} additional generic mana`">Tax +{{ commanderTaxFor('opponent') }}</span>
                  <button type="button" aria-label="Add one commander tax increment" :disabled="!canChangeCommanderTax('opponent')" @click="changeCommanderTax('opponent', 2)">+</button>
                </div>
                <span>{{ zone.cards.length }}</span>
              </div>
            </div>

            <div v-if="zone.cards.length || zone.key === 'opponent-battlefield'" class="opponent-zone-cards">
              <p v-if="zone.key === 'opponent-battlefield' && !zone.cards.length" class="opponent-zone-empty">Drop cards here.</p>
              <div
                v-for="(entry, index) in displayedEntries(zone)"
                :key="entry.key"
                class="card-group"
                :class="{ 'is-card-group': entry.groupId }"
                :role="entry.groupId ? 'group' : null"
                :aria-label="entry.groupId ? `${entry.cards.length} grouped cards` : undefined"
                :style="zone.key === 'opponent-battlefield'
                  ? { ...battlefieldEntryStyle(entry, index, multiplayerMode), ...(entry.groupId ? { '--stacked-card-count': entry.cards.length - 1 } : {}) }
                  : entry.groupId ? { '--stacked-card-count': entry.cards.length - 1 } : undefined"
              >
                <article
                  v-for="(card, index) in entry.displayCards"
                  :key="card.gameId"
                  class="game-card opponent-game-card"
                  :class="{
                    'game-card-tapped': card.tapped,
                    'opponent-perspective-card': multiplayerMode && zone.key === 'opponent-battlefield',
                    'is-touch-draggable': canPointerDragBattlefieldCard(card),
                    'is-newly-placed': newlyPlacedCardIds.has(card.gameId),
                    'is-group-selected': groupSelection === card.gameId,
                    'is-grouped-card': entry.groupId && card.gameId !== entry.mainCard.gameId,
                    'is-group-main-card': entry.groupId && card.gameId === entry.mainCard.gameId,
                    'is-combat-linked': card.attackTargetId || card.blockedAttackerId
                  }"
                  :style="{
                    ...(entry.groupId ? { '--stack-index': index, zIndex: card.gameId === entry.mainCard.gameId ? entry.cards.length : index + 1 } : {}),
                    ...(isCombatZone(zone.key) && (card.attackTargetId || card.blockedAttackerId) ? combatLinkStyle(card) : {})
                  }"
                  :draggable="(canUseLiveGameActions || canMoveLiveCardsToGraveyard) && (!multiplayerMode || card.owner === 'local')"
                  @dragstart="startCardDrag(card, $event)"
                  @dragend="clearDraggedCard"
                  @dragover.prevent.stop
                  @drop.prevent.stop="dropOnCard(card, $event)"
                  @pointerdown="startBattlefieldPointerDrag(card, $event)"
                  @pointermove="moveBattlefieldPointerDrag"
                  @pointerup="finishBattlefieldPointerDrag(card, $event)"
                  @pointercancel="cancelBattlefieldPointerDrag"
                  @mouseenter="hoverCard(card)"
                  @mouseleave="clearFocusedCard(card)"
                >
                  <button
                    class="game-card-face"
                    :class="{ 'is-face-down': card.faceDown }"
                    type="button"
                    :aria-label="canTapCard(card) ? (card.tapped ? 'Untap card' : 'Tap card') : (card.faceDown ? 'Inspect face-down card' : `Inspect ${card.isToken ? 'token ' : ''}${displayedFace(card).name || card.name}`)"
                    @click="handleCardClick(card)"
                  >
                    <span v-if="card.faceDown" class="face-down-card-back" aria-hidden="true">✳</span>
                    <template v-else>
                      <img v-if="displayedFace(card).imageUrl" class="game-card-image" :src="displayedFace(card).imageUrl" :alt="displayedFace(card).name || card.name" loading="lazy" />
                      <span v-else class="game-card-placeholder" aria-hidden="true">✳</span>
                      <span v-if="card.isToken" class="game-card-token-label">TOKEN</span>
                      <span v-if="!entry.groupId || card.gameId === entry.mainCard.gameId" class="game-card-name">{{ displayedFace(card).name || card.name }}</span>
                    </template>
                  </button>
                  <span v-if="isPlayArea(card.zone) && displayedCounters(card).length && (!entry.groupId || card.gameId === entry.mainCard.gameId)" class="counter-chips">
                    <span v-for="counter in displayedCounters(card)" :key="`${counter.kind || 'standard'}-${counter.name}`" :class="{ 'summoning-sickness-counter': isSummoningSicknessCounter(counter) }">
                      {{ counter.name }}<template v-if="counter.kind !== 'keyword'"> · {{ counter.count }}</template>
                    </span>
                  </span>
                  <div v-if="isPlayArea(card.zone) && !card.faceDown && (currentStats(card) || loyaltyCounterCount(card) || battleDefenseCounterCount(card) !== null) && (!entry.groupId || card.gameId === entry.mainCard.gameId)" class="game-card-stats">
                    <span v-if="loyaltyCounterCount(card)" class="loyalty-count" :aria-label="`${loyaltyCounterCount(card)} loyalty counters`">{{ loyaltyCounterCount(card) }}</span>
                    <span v-if="battleDefenseCounterCount(card) !== null" class="battle-defense-count" :aria-label="`${battleDefenseCounterCount(card)} defense counters`">DEF {{ battleDefenseCounterCount(card) }}</span>
                    <span v-if="currentStats(card)" class="power-toughness" :class="{ 'power-toughness-overridden': hasPowerToughnessCounters(card) }">{{ currentStats(card) }}</span>
                  </div>
                  <span v-if="!card.faceDown && card.markedDamage" class="damage-chip">{{ card.markedDamage }} damage</span>
                  <span v-if="isPlayArea(card.zone) && isBattleCard(card)" class="battle-defender-chip">Defender: {{ battleDefenderLabel(card) }}</span>
                  <button v-if="isCombatZone(card.zone) && !card.faceDown && combatRoleLabel(card)" class="combat-role-chip" type="button" :aria-label="`Inspect combat details: ${combatRoleLabel(card)}`" @click.stop="inspectCard(card)">{{ combatRoleLabel(card) }}</button>
                  <button
                    v-if="isFaceDownZone(card.zone) && (!multiplayerMode || card.owner === 'local') && (!entry.groupId || card.gameId === entry.mainCard.gameId)"
                    class="face-down-toggle"
                    type="button"
                    :aria-label="card.faceDown ? 'Turn face up' : 'Turn face down'"
                    :title="card.faceDown ? 'Turn face up' : 'Turn face down'"
                    :disabled="!canUseLiveGameActions"
                    @click.stop="toggleFaceDown(card)"
                  >
                    {{ card.faceDown ? "↑" : "↓" }}
                  </button>
                  <details v-if="!multiplayerMode || card.owner === 'local' || card.zone === 'stack'" class="game-card-tools" :class="{ 'has-combat-controls': isCombatZone(card.zone) && (card.attackTargetId || card.blockedAttackerId) }" @click="closeCardActionMenu">
                    <summary aria-label="Opponent card actions">•••</summary>
                    <select
                      v-if="(!card.faceDown && hasOracleText(card)) || isBattlefieldZone(card.zone) || card.groupId"
                      class="tap-button"
                      aria-label="Choose action"
                      @change="handleCardAction(card, $event)"
                    >
                      <option value="" disabled>Choose action…</option>
                      <option v-if="!card.faceDown && hasOracleText(card)" value="explain" :disabled="isExplainingCard">Explain rules</option>
                      <option v-if="isPlayArea(card.zone) && !card.faceDown && hasOracleText(card)" value="activate" :disabled="!canUseLiveGameActions">Activate ability</option>
                      <option v-if="isBattlefieldZone(card.zone)" value="group" :disabled="!canUseLiveGameActions">
                        {{ groupSelection === card.gameId ? "Cancel group selection" : groupSelection ? "Group with selected card" : "Select to group" }}
                      </option>
                      <option v-if="card.groupId" value="ungroup" :disabled="!canUseLiveGameActions">Ungroup</option>
                    </select>
                    <label v-if="isBattleCard(card) && (isHandZone(card.zone) || card.zone === 'stack')" :for="`battle-defender-${card.gameId}`">Battle defender</label>
                    <select
                      v-if="isBattleCard(card) && (isHandZone(card.zone) || card.zone === 'stack')"
                      :id="`battle-defender-${card.gameId}`"
                      :value="card.defenderId || ''"
                      :disabled="!canUseLiveGameActions"
                      @change="setBattleDefender(card, $event.target.value)"
                    >
                      <option value="">Choose a defender…</option>
                      <option v-for="defender in battleDefenderOptions(card)" :key="defender.id" :value="defender.id">{{ defender.label }}</option>
                    </select>
                    <span v-if="isEnchantment(card) && card.zone !== 'stack' && card.stackTargetId">Target: {{ stackTargetLabel(card) }}</span>
                    <label v-if="isCombatZone(card.zone) && combatCreature(card) && activeCombatOwner === sideOfCard(card)" :for="`attack-target-${card.gameId}`">Attack target</label>
                    <select
                      v-if="isCombatZone(card.zone) && combatCreature(card) && activeCombatOwner === sideOfCard(card)"
                      :id="`attack-target-${card.gameId}`"
                      :value="card.attackTargetId || ''"
                      :disabled="!canUseLiveGameActions"
                      @change="setCombatTarget(card, $event.target.value); closeCardActionMenu($event)"
                    >
                      <option value="">Choose a target…</option>
                      <option v-for="target in attackTargetOptions(card)" :key="target.id" :value="target.id">{{ target.label }}</option>
                    </select>
                    <label v-if="isCombatZone(card.zone) && combatCreature(card) && activeCombatOwner !== sideOfCard(card)" :for="`block-attacker-${card.gameId}`">Attackers to block…</label>
                    <select
                      v-if="isCombatZone(card.zone) && combatCreature(card) && activeCombatOwner !== sideOfCard(card)"
                      :id="`block-attacker-${card.gameId}`"
                      :value="card.blockedAttackerId || ''"
                      :disabled="!canUseLiveGameActions"
                      @change="setCombatBlock(card, $event.target.value); closeCardActionMenu($event)"
                    >
                      <option value="">Choose an attacker…</option>
                      <option v-for="attacker in combatAttackersFor(card)" :key="attacker.gameId" :value="attacker.gameId">{{ attacker.name }}</option>
                    </select>
                    <div v-if="isCombatZone(card.zone) && card.attackTargetId" class="combat-assignment">
                      <span>Attacking {{ attackTargetLabel(card) }}</span>
                      <span v-if="blockersFor(card).length">Blocked by {{ blockersFor(card).map((blocker) => blocker.name).join(', ') }}</span>
                      <div class="damage-allocation">
                        <div v-for="blocker in blockersFor(card)" :key="blocker.gameId" class="damage-row">
                          <label :for="`damage-${card.gameId}-${blocker.gameId}`">{{ blocker.name }}</label>
                          <input :id="`damage-${card.gameId}-${blocker.gameId}`" v-model.number="damageDraftFor(card).blockers[blocker.gameId]" type="number" min="0" step="1" :aria-label="`Damage assigned to ${blocker.name}`" :disabled="!canUseLiveGameActions" />
                        </div>
                        <div class="damage-row">
                          <label :for="`target-damage-${card.gameId}`">Damage to {{ attackTargetLabel(card) }}</label>
                          <input :id="`target-damage-${card.gameId}`" v-model.number="damageDraftFor(card).targetAmount" type="number" min="0" step="1" :disabled="!canUseLiveGameActions" />
                        </div>
                        <button class="tap-button" type="button" :disabled="!canUseLiveGameActions" @click="applyCombatDamage(card)">Apply assignment</button>
                      </div>
                      <span v-if="card.damageAssignment">Applied: {{ card.damageAssignment.targetAmount }} to {{ attackTargetLabel(card) }}</span>
                    </div>
                    <button
                      v-if="isFaceDownZone(card.zone) && entry.groupId && card.gameId !== entry.mainCard.gameId"
                      class="tap-button"
                      type="button"
                      :disabled="!canUseLiveGameActions"
                      @click="toggleFaceDown(card)"
                    >
                      {{ card.faceDown ? "Turn face up" : "Turn face down" }}
                    </button>
                    <label v-if="(isPlayArea(card.zone) || isHandZone(card.zone)) && !card.faceDown && card.faces?.length > 1" :for="`face-${card.gameId}`">Show face</label>
                    <select
                      v-if="(isPlayArea(card.zone) || isHandZone(card.zone)) && !card.faceDown && card.faces?.length > 1"
                      :id="`face-${card.gameId}`"
                      :value="card.faceIndex || 0"
                      :disabled="!canUseLiveGameActions"
                      @change="changeFace(card, Number($event.target.value)); closeCardActionMenu($event)"
                    >
                      <option v-for="(face, index) in card.faces" :key="face.name" :value="index">{{ face.name }}</option>
                    </select>
                    <button v-if="isHandZone(card.zone) && isLandCard(card)" class="tap-button" type="button" :disabled="!canUseLiveGameActions" @click="moveCard(card, 'battlefield'); closeCardActionMenu($event)">Play land</button>
                    <button v-else-if="isHandZone(card.zone) || isCommandZone(card.zone)" class="tap-button" type="button" :disabled="!canUseLiveGameActions || isLandCard(card)" @click="moveCard(card, 'stack'); closeCardActionMenu($event)">Cast to stack</button>
                    <label :for="`move-${card.gameId}`">Move to</label>
                    <select :id="`move-${card.gameId}`" :value="card.zone" :disabled="!canUseLiveGameActions && !canMoveCardWithoutPriority(card, 'graveyard')" @change="moveCard(card, $event.target.value); closeCardActionMenu($event)">
                      <option v-for="destination in availableZoneDefinitions" :key="destination.key" :value="destination.key" :disabled="(!canUseLiveGameActions && destination.key !== card.zone && !canMoveCardWithoutPriority(card, destination.key)) || !canMoveCardToZone(card, destination.key)">
                        {{ destination.label }}
                      </option>
                    </select>
                    <form v-if="isPlayArea(card.zone)" class="counter-form" @submit.prevent="addCounter(card)">
                      <label :for="`counter-${card.gameId}`">Counter type</label>
                      <div>
                        <select :id="`counter-${card.gameId}`" v-model="card.counterDraft" aria-label="Counter type" :disabled="!canUseLiveGameActions" @change="card.counterNameDraft = ''">
                          <option v-for="counterType in cardCounterTypes" :key="counterType.value" :value="counterType.value">{{ counterType.label }}</option>
                        </select>
                        <button type="submit" :disabled="!canUseLiveGameActions || !counterNameFor(card)">Add</button>
                      </div>
                      <input
                        v-if="['Keyword', 'Custom'].includes(card.counterDraft)"
                        v-model.trim="card.counterNameDraft"
                        type="text"
                        :maxlength="card.counterDraft === 'Keyword' ? 56 : 64"
                        :aria-label="card.counterDraft === 'Keyword' ? 'Keyword counter name' : 'Custom counter name'"
                        :placeholder="card.counterDraft === 'Keyword' ? 'Keyword (e.g. flying)' : 'Custom (e.g. +2/+1)'"
                      />
                    </form>
                    <div v-if="isPlayArea(card.zone) && card.counters.length" class="counter-list">
                      <div v-for="counter in card.counters" :key="`${counter.kind || 'standard'}-${counter.name}`">
                        <span>{{ counter.name }}<template v-if="counter.kind !== 'keyword'">: {{ counter.count }}</template></span>
                        <button type="button" :disabled="!canUseLiveGameActions || ((counter.kind || 'standard') === 'standard' && counter.name.toLowerCase() === 'defense' && counter.count <= 0)" :aria-label="`Remove one ${counter.name} counter`" @click="changeCounter(card, counter, -1)">−</button>
                        <button type="button" :disabled="!canUseLiveGameActions" :aria-label="`Add one ${counter.name} counter`" @click="changeCounter(card, counter, 1)">+</button>
                      </div>
                    </div>
                  </details>
                </article>
              </div>
            </div>
            <p v-else-if="zone.key !== 'opponent-combat'" class="opponent-zone-empty">No cards in this zone.</p>
          </section>
        </div>
      </section>

      <section
        v-if="stackCards.length"
        class="stack-zone"
        aria-label="Spells on the stack"
      >
        <div
          class="stack-items"
          :style="{ marginLeft: `${-(stackCards.length - 1) * 14}px`, marginTop: `${-(stackCards.length - 1) * 10}px` }"
        >
          <article
            v-for="(card, index) in stackCards.slice().reverse()"
            :key="card.gameId"
            class="stack-item"
            :class="{ 'is-stack-top': index === 0 }"
            :style="{
              transform: `translate(${(stackCards.length - index - 1) * 28}px, ${(stackCards.length - index - 1) * 20}px)`,
              zIndex: stackCards.length - index
            }"
            :draggable="canUseLiveGameActions || (card.zone !== 'stack' && card.owner === 'local' && canMoveLiveCardsToGraveyard)"
            @dragstart="startCardDrag(card, $event)"
            @dragend="clearDraggedCard"
            @dragover.prevent.stop
            @drop.prevent.stop="dropOnCard(card, $event)"
          >
            <img
              v-if="!card.faceDown && displayedFace(card).imageUrl"
              class="stack-item-image"
              :src="displayedFace(card).imageUrl"
              :alt="displayedFace(card).name || card.name"
              loading="lazy"
            />
            <div v-else class="stack-item-image stack-item-card-back">{{ card.faceDown ? "Face-down card" : "No card art" }}</div>
            <details class="game-card-tools stack-card-tools" @click="closeCardActionMenu">
              <summary :aria-label="`Actions for ${card.faceDown ? 'face-down card' : card.name}`">•••</summary>
              <label v-if="!card.isAbility" :for="`stack-target-${card.gameId}`">Target</label>
              <select
                v-if="!card.isAbility"
                :id="`stack-target-${card.gameId}`"
                :value="card.stackTargetId || ''"
                :disabled="!canUseLiveGameActions || (isLiveGame && card.owner !== 'local')"
                @change="setStackTarget(card, $event.target.value); closeCardActionMenu($event)"
              >
                <option value="">Choose a target…</option>
                <option v-for="target in stackTargetOptions(card)" :key="target.id" :value="target.id">{{ target.label }}</option>
              </select>
              <span v-if="card.isAbility">Ability from {{ card.name.replace(/ - Ability$/, '') }}</span>
              <button
                v-if="card.isAbility && stackCards[stackCards.length - 1] === card"
                class="tap-button"
                type="button"
                :disabled="isLiveGame && !canUseLiveGameActions"
                @click="resolveStackAbility(card); closeCardActionMenu($event)"
              >Resolve ability</button>
              <label v-if="!card.isAbility" :for="`stack-move-${card.gameId}`">Move to</label>
              <select
                v-if="!card.isAbility"
                :id="`stack-move-${card.gameId}`"
                :value="card.zone"
                :disabled="!canUseLiveGameActions"
                @change="moveCard(card, $event.target.value); closeCardActionMenu($event)"
              >
                <option
                  v-for="destination in availableZoneDefinitions"
                  :key="destination.key"
                  :value="destination.key"
                  :disabled="!canMoveCardToZone(card, destination.key) || (!canUseLiveGameActions && destination.key !== card.zone)"
                >{{ destination.label }}</option>
              </select>
            </details>
          </article>
        </div>
      </section>

      <section class="game-zones" aria-label="Local player zones">
        <div class="local-player-info">
          <div class="local-player-name"><strong>{{ multiplayerMode ? localPlayer?.username || "You" : "Local player" }}</strong></div>
          <select
            v-if="!multiplayerMode"
            class="local-deck-select"
            aria-label="Choose your deck"
            :value="selectedLocalDeckId"
            :disabled="!isAuthenticated || isLoadingOpponentDecks || isLoadingLocalDeck || !playtestDecks.length"
            @change="selectLocalDeck($event.target.value)"
          >
            <option value="">
              {{ !isAuthenticated ? "Sign in to load decks" : isLoadingOpponentDecks || isLoadingLocalDeck ? "Loading…" : !playtestDecks.length ? "No decks available" : filteredPlaytestDecks.length ? "Choose your deck…" : deckFilter ? "No decks match your filter and format" : `No ${format} decks available` }}
            </option>
            <option
              v-for="deckOption in playtestDecks"
              :key="deckOption.id"
              :value="deckOption.id"
              :disabled="deckOption.id === selectedOpponentDeckId"
            >
              {{ deckOption.name }} · {{ deckOption.ownerUsername }}
            </option>
          </select>
          <span v-else class="live-deck-label">{{ localDeck?.name || "Your deck" }}</span>
          <div class="life-tracker" aria-label="Life total">
            <button type="button" aria-label="Lose one life" :disabled="!canUseLiveGameActions" @click="changeLife(-1)">−</button>
            <button class="life-total-button" type="button" aria-label="Open life history" title="Open life history" @click="openLifeHistory">
              <strong>{{ life }}</strong><span>LIFE</span>
            </button>
            <button type="button" aria-label="Gain one life" :disabled="!canUseLiveGameActions" @click="changeLife(1)">+</button>
          </div>
          <div class="poison-tracker" aria-label="Your poison counters">
            <button type="button" aria-label="Remove one poison counter" :disabled="!canUseLiveGameActions || poison === 0" @click="changePoison('local', -1)">−</button>
            <span>{{ poison }} POISON</span>
            <button type="button" aria-label="Add one poison counter" :disabled="!canUseLiveGameActions" @click="changePoison('local', 1)">+</button>
          </div>
        </div>

        <section
          v-for="zone in localZones"
          :key="zone.key"
          class="game-zone"
          :class="[`zone-${zone.key}`, { 'is-positioned-battlefield': zone.key === 'battlefield' }]"
          :aria-label="zone.label"
          @dragover="allowZoneDrop(zone.key, $event)"
          @drop="handleZoneDrop(zone.key, $event)"
        >
          <div v-if="zone.key !== 'combat'" class="zone-label">
            <h3>{{ zone.label }}</h3>
            <div class="zone-label-actions">
              <button
                v-if="zone.key === 'battlefield'"
                class="create-token-button"
                type="button"
                :disabled="!canUseLiveGameActions"
                @click="openTokenDialog"
              >
                Add token
              </button>
              <div v-if="zone.key === 'command'" class="commander-tax" role="group" aria-label="Your commander tax">
                <button type="button" aria-label="Subtract one commander tax increment" :disabled="!canChangeCommanderTax('local') || commanderTaxFor('local') < 2" @click="changeCommanderTax('local', -2)">−</button>
                <span class="commander-tax-value" :aria-label="`Your commander tax: ${commanderTaxFor('local')} additional generic mana`">Tax +{{ commanderTaxFor('local') }}</span>
                <button type="button" aria-label="Add one commander tax increment" :disabled="!canChangeCommanderTax('local')" @click="changeCommanderTax('local', 2)">+</button>
              </div>
              <span>{{ zone.key === "library" ? library.length : zone.cards.length }}</span>
              <span v-if="zone.key === 'library'">Draw: {{ cardsDrawnThisTurn }}</span>
            </div>
          </div>

          <div v-if="zone.key === 'library'" class="library-controls">
            <div class="library-stack" aria-hidden="true"><span>✳</span></div>
            <div class="library-actions">
              <button type="button" :disabled="!canUseLiveGameActions || !library.length" @click="drawCard()">Draw</button>
              <button type="button" :disabled="openingHandButtonDisabled || openingHandActionBusy" @click="drawStartingHand()">{{ openingHandButtonLabel }}</button>
              <button
                v-if="hasDrawnOpeningHand"
                type="button"
                :disabled="hasKeptOpeningHand || openingHandActionBusy || isUndoPending"
                @click="keepStartingHand"
              >
                {{ hasKeptOpeningHand ? "Hand kept" : "Keep hand" }}
              </button>
              <button type="button" :disabled="!canUseLiveGameActions || !library.length" @click="millCard()">Mill</button>
              <button type="button" :disabled="!canUseLiveGameActions || !library.length || isLibrarySearchBusy || isUndoPending" @click="openLibrarySearch">Search</button>
              <label class="library-look-count">
                Cards
                <input v-model.number="libraryLookCount" type="number" min="1" :max="library.length" step="1" aria-label="Number of cards to look at" :disabled="isLibraryActionBusy" />
              </label>
              <button type="button" :disabled="!canUseLiveGameActions || !canBeginLibraryAction || isLibraryActionBusy" @click="beginLibraryAction('scry')">Scry {{ libraryLookCount }}</button>
              <button type="button" :disabled="!canUseLiveGameActions || !canBeginLibraryAction || isLibraryActionBusy" @click="beginLibraryAction('surveil')">Surveil {{ libraryLookCount }}</button>
              <button type="button" :disabled="!canUseLiveGameActions || library.length < 2" @click="shuffleLibrary()">Shuffle</button>
            </div>
          </div>

          <div v-else-if="zone.cards.length || zone.key === 'battlefield'" class="zone-cards">
            <p v-if="zone.key === 'battlefield' && !zone.cards.length" class="zone-empty">Drop cards here.</p>
            <div
              v-for="(entry, index) in displayedEntries(zone)"
              :key="entry.key"
              class="card-group"
              :class="{ 'is-card-group': entry.groupId }"
              :role="entry.groupId ? 'group' : null"
              :aria-label="entry.groupId ? `${entry.cards.length} grouped cards` : undefined"
              :style="zone.key === 'battlefield'
                ? { ...battlefieldEntryStyle(entry, index), ...(entry.groupId ? { '--stacked-card-count': entry.cards.length - 1 } : {}) }
                : entry.groupId ? { '--stacked-card-count': entry.cards.length - 1 } : undefined"
            >
              <article
                v-for="(card, index) in entry.displayCards"
                :key="card.gameId"
                class="game-card"
                :class="{
                  'game-card-tapped': card.tapped,
                  'is-touch-draggable': canPointerDragBattlefieldCard(card),
                  'is-newly-placed': newlyPlacedCardIds.has(card.gameId),
                  'is-group-selected': groupSelection === card.gameId,
                  'is-grouped-card': entry.groupId && card.gameId !== entry.mainCard.gameId,
                  'is-group-main-card': entry.groupId && card.gameId === entry.mainCard.gameId,
                  'is-combat-linked': card.attackTargetId || card.blockedAttackerId
                }"
                :style="{
                  ...(entry.groupId ? { '--stack-index': index, zIndex: card.gameId === entry.mainCard.gameId ? entry.cards.length : index + 1 } : {}),
                  ...(isCombatZone(zone.key) && (card.attackTargetId || card.blockedAttackerId) ? combatLinkStyle(card) : {})
                }"
                :draggable="(canUseLiveGameActions || canMoveLiveCardsToGraveyard) && (!multiplayerMode || card.owner === 'local')"
                @dragstart="startCardDrag(card, $event)"
                @dragend="clearDraggedCard"
                @dragover.prevent.stop
                @drop.prevent.stop="dropOnCard(card, $event)"
                @pointerdown="startBattlefieldPointerDrag(card, $event)"
                @pointermove="moveBattlefieldPointerDrag"
                @pointerup="finishBattlefieldPointerDrag(card, $event)"
                @pointercancel="cancelBattlefieldPointerDrag"
                @mouseenter="hoverCard(card)"
                @mouseleave="clearFocusedCard(card)"
              >
                <button
                  class="game-card-face"
                  :class="{ 'is-face-down': card.faceDown }"
                  type="button"
                  :aria-label="canTapCard(card) ? (card.tapped ? 'Untap card' : 'Tap card') : (card.faceDown ? 'Inspect face-down card' : `Inspect ${card.isToken ? 'token ' : ''}${displayedFace(card).name || card.name}`)"
                  @click="handleCardClick(card)"
                >
                  <span v-if="card.faceDown" class="face-down-card-back" aria-hidden="true">✳</span>
                  <template v-else>
                    <img v-if="displayedFace(card).imageUrl" class="game-card-image" :src="displayedFace(card).imageUrl" :alt="displayedFace(card).name || card.name" loading="lazy" />
                    <span v-else class="game-card-placeholder" aria-hidden="true">✳</span>
                    <span v-if="card.isToken" class="game-card-token-label">TOKEN</span>
                    <span v-if="!entry.groupId || card.gameId === entry.mainCard.gameId" class="game-card-name">{{ displayedFace(card).name || card.name }}</span>
                  </template>
                </button>
                <span v-if="isPlayArea(card.zone) && displayedCounters(card).length && (!entry.groupId || card.gameId === entry.mainCard.gameId)" class="counter-chips">
                  <span v-for="counter in displayedCounters(card)" :key="`${counter.kind || 'standard'}-${counter.name}`" :class="{ 'summoning-sickness-counter': isSummoningSicknessCounter(counter) }">
                    {{ counter.name }}<template v-if="counter.kind !== 'keyword'"> · {{ counter.count }}</template>
                  </span>
                </span>
                <div v-if="isPlayArea(card.zone) && !card.faceDown && (currentStats(card) || loyaltyCounterCount(card) || battleDefenseCounterCount(card) !== null) && (!entry.groupId || card.gameId === entry.mainCard.gameId)" class="game-card-stats">
                  <span v-if="loyaltyCounterCount(card)" class="loyalty-count" :aria-label="`${loyaltyCounterCount(card)} loyalty counters`">{{ loyaltyCounterCount(card) }}</span>
                  <span v-if="battleDefenseCounterCount(card) !== null" class="battle-defense-count" :aria-label="`${battleDefenseCounterCount(card)} defense counters`">DEF {{ battleDefenseCounterCount(card) }}</span>
                  <span v-if="currentStats(card)" class="power-toughness" :class="{ 'power-toughness-overridden': hasPowerToughnessCounters(card) }">{{ currentStats(card) }}</span>
                </div>
                <span v-if="!card.faceDown && card.markedDamage" class="damage-chip">{{ card.markedDamage }} damage</span>
                <span v-if="isPlayArea(card.zone) && isBattleCard(card)" class="battle-defender-chip">Defender: {{ battleDefenderLabel(card) }}</span>
                <button v-if="isCombatZone(card.zone) && !card.faceDown && combatRoleLabel(card)" class="combat-role-chip" type="button" :aria-label="`Inspect combat details: ${combatRoleLabel(card)}`" @click.stop="inspectCard(card)">{{ combatRoleLabel(card) }}</button>
                <button
                  v-if="isFaceDownZone(card.zone) && (!multiplayerMode || card.owner === 'local') && (!entry.groupId || card.gameId === entry.mainCard.gameId)"
                  class="face-down-toggle"
                  type="button"
                  :aria-label="card.faceDown ? 'Turn face up' : 'Turn face down'"
                  :title="card.faceDown ? 'Turn face up' : 'Turn face down'"
                  :disabled="!canUseLiveGameActions"
                  @click.stop="toggleFaceDown(card)"
                >
                  {{ card.faceDown ? "↑" : "↓" }}
                </button>
                <details v-if="!multiplayerMode || card.owner === 'local' || card.zone === 'stack'" class="game-card-tools" :class="{ 'has-combat-controls': isCombatZone(card.zone) && (card.attackTargetId || card.blockedAttackerId) }" @click="closeCardActionMenu">
                  <summary aria-label="Card actions">•••</summary>
                  <select
                    v-if="(!card.faceDown && hasOracleText(card)) || isBattlefieldZone(card.zone) || card.groupId"
                    class="tap-button"
                    aria-label="Choose action"
                    @change="handleCardAction(card, $event)"
                  >
                    <option value="" disabled>Choose action…</option>
                    <option v-if="!card.faceDown && hasOracleText(card)" value="explain" :disabled="isExplainingCard">Explain rules</option>
                    <option v-if="isPlayArea(card.zone) && !card.faceDown && hasOracleText(card)" value="activate" :disabled="!canUseLiveGameActions">Activate ability</option>
                    <option v-if="isBattlefieldZone(card.zone)" value="group" :disabled="!canUseLiveGameActions">
                      {{ groupSelection === card.gameId ? "Cancel group selection" : groupSelection ? "Group with selected card" : "Select to group" }}
                    </option>
                    <option v-if="card.groupId" value="ungroup" :disabled="!canUseLiveGameActions">Ungroup</option>
                  </select>
                  <label v-if="isBattleCard(card) && (isHandZone(card.zone) || card.zone === 'stack')" :for="`battle-defender-${card.gameId}`">Battle defender</label>
                  <select
                    v-if="isBattleCard(card) && (isHandZone(card.zone) || card.zone === 'stack')"
                    :id="`battle-defender-${card.gameId}`"
                    :value="card.defenderId || ''"
                    :disabled="!canUseLiveGameActions"
                    @change="setBattleDefender(card, $event.target.value)"
                  >
                    <option value="">Choose a defender…</option>
                    <option v-for="defender in battleDefenderOptions(card)" :key="defender.id" :value="defender.id">{{ defender.label }}</option>
                  </select>
                  <span v-if="isEnchantment(card) && card.zone !== 'stack' && card.stackTargetId">Target: {{ stackTargetLabel(card) }}</span>
                  <label v-if="isCombatZone(card.zone) && combatCreature(card) && activeCombatOwner === sideOfCard(card)" :for="`attack-target-${card.gameId}`">Attack target</label>
                  <select
                    v-if="isCombatZone(card.zone) && combatCreature(card) && activeCombatOwner === sideOfCard(card)"
                    :id="`attack-target-${card.gameId}`"
                    :value="card.attackTargetId || ''"
                    :disabled="!canUseLiveGameActions"
                    @change="setCombatTarget(card, $event.target.value); closeCardActionMenu($event)"
                  >
                    <option value="">Choose a target…</option>
                    <option v-for="target in attackTargetOptions(card)" :key="target.id" :value="target.id">{{ target.label }}</option>
                  </select>
                  <label v-if="isCombatZone(card.zone) && combatCreature(card) && activeCombatOwner !== sideOfCard(card)" :for="`block-attacker-${card.gameId}`">Attackers to block…</label>
                  <select
                    v-if="isCombatZone(card.zone) && combatCreature(card) && activeCombatOwner !== sideOfCard(card)"
                    :id="`block-attacker-${card.gameId}`"
                    :value="card.blockedAttackerId || ''"
                    :disabled="!canUseLiveGameActions"
                    @change="setCombatBlock(card, $event.target.value); closeCardActionMenu($event)"
                  >
                    <option value="">Choose an attacker…</option>
                    <option v-for="attacker in combatAttackersFor(card)" :key="attacker.gameId" :value="attacker.gameId">{{ attacker.name }}</option>
                  </select>
                  <div v-if="isCombatZone(card.zone) && card.attackTargetId" class="combat-assignment">
                    <span>Attacking {{ attackTargetLabel(card) }}</span>
                    <span v-if="blockersFor(card).length">Blocked by {{ blockersFor(card).map((blocker) => blocker.name).join(', ') }}</span>
                    <div class="damage-allocation">
                      <div v-for="blocker in blockersFor(card)" :key="blocker.gameId" class="damage-row">
                        <label :for="`damage-${card.gameId}-${blocker.gameId}`">{{ blocker.name }}</label>
                        <input :id="`damage-${card.gameId}-${blocker.gameId}`" v-model.number="damageDraftFor(card).blockers[blocker.gameId]" type="number" min="0" step="1" :aria-label="`Damage assigned to ${blocker.name}`" :disabled="!canUseLiveGameActions" />
                      </div>
                      <div class="damage-row">
                        <label :for="`target-damage-${card.gameId}`">Damage to {{ attackTargetLabel(card) }}</label>
                        <input :id="`target-damage-${card.gameId}`" v-model.number="damageDraftFor(card).targetAmount" type="number" min="0" step="1" :disabled="!canUseLiveGameActions" />
                      </div>
                      <button class="tap-button" type="button" :disabled="!canUseLiveGameActions" @click="applyCombatDamage(card)">Apply assignment</button>
                    </div>
                    <span v-if="card.damageAssignment">Applied: {{ card.damageAssignment.targetAmount }} to {{ attackTargetLabel(card) }}</span>
                  </div>
                  <button
                    v-if="isFaceDownZone(card.zone) && entry.groupId && card.gameId !== entry.mainCard.gameId"
                    class="tap-button"
                    type="button"
                    :disabled="!canUseLiveGameActions"
                    @click="toggleFaceDown(card)"
                  >
                    {{ card.faceDown ? "Turn face up" : "Turn face down" }}
                  </button>
                  <label v-if="(isPlayArea(card.zone) || isHandZone(card.zone)) && !card.faceDown && card.faces?.length > 1" :for="`face-${card.gameId}`">Show face</label>
                  <select
                    v-if="(isPlayArea(card.zone) || isHandZone(card.zone)) && !card.faceDown && card.faces?.length > 1"
                    :id="`face-${card.gameId}`"
                    :value="card.faceIndex || 0"
                    :disabled="!canUseLiveGameActions"
                    @change="changeFace(card, Number($event.target.value)); closeCardActionMenu($event)"
                  >
                    <option v-for="(face, index) in card.faces" :key="face.name" :value="index">{{ face.name }}</option>
                  </select>
                  <button v-if="isHandZone(card.zone) && isLandCard(card)" class="tap-button" type="button" :disabled="!canUseLiveGameActions" @click="moveCard(card, 'battlefield'); closeCardActionMenu($event)">Play land</button>
                  <button v-else-if="isHandZone(card.zone) || isCommandZone(card.zone)" class="tap-button" type="button" :disabled="!canUseLiveGameActions || isLandCard(card)" @click="moveCard(card, 'stack'); closeCardActionMenu($event)">Cast to stack</button>
                  <label :for="`move-${card.gameId}`">Move to</label>
                  <select :id="`move-${card.gameId}`" :value="card.zone" :disabled="!canUseLiveGameActions && !canMoveCardWithoutPriority(card, 'graveyard')" @change="moveCard(card, $event.target.value); closeCardActionMenu($event)">
                    <option v-for="destination in availableZoneDefinitions" :key="destination.key" :value="destination.key" :disabled="(!canUseLiveGameActions && destination.key !== card.zone && !canMoveCardWithoutPriority(card, destination.key)) || !canMoveCardToZone(card, destination.key)">
                      {{ destination.label }}
                    </option>
                  </select>
                  <form v-if="isPlayArea(card.zone)" class="counter-form" @submit.prevent="addCounter(card)">
                    <label :for="`counter-${card.gameId}`">Counter type</label>
                    <div>
                      <select :id="`counter-${card.gameId}`" v-model="card.counterDraft" aria-label="Counter type" :disabled="!canUseLiveGameActions" @change="card.counterNameDraft = ''">
                        <option v-for="counterType in cardCounterTypes" :key="counterType.value" :value="counterType.value">{{ counterType.label }}</option>
                      </select>
                      <button type="submit" :disabled="!canUseLiveGameActions || !counterNameFor(card)">Add</button>
                    </div>
                    <input
                      v-if="['Keyword', 'Custom'].includes(card.counterDraft)"
                      v-model.trim="card.counterNameDraft"
                      type="text"
                      :maxlength="card.counterDraft === 'Keyword' ? 56 : 64"
                      :aria-label="card.counterDraft === 'Keyword' ? 'Keyword counter name' : 'Custom counter name'"
                      :placeholder="card.counterDraft === 'Keyword' ? 'Keyword (e.g. flying)' : 'Custom (e.g. +2/+1)'"
                    />
                  </form>
                  <div v-if="isPlayArea(card.zone) && card.counters.length" class="counter-list">
                    <div v-for="counter in card.counters" :key="`${counter.kind || 'standard'}-${counter.name}`">
                      <span>{{ counter.name }}<template v-if="counter.kind !== 'keyword'">: {{ counter.count }}</template></span>
                      <button type="button" :disabled="!canUseLiveGameActions || ((counter.kind || 'standard') === 'standard' && counter.name.toLowerCase() === 'defense' && counter.count <= 0)" :aria-label="`Remove one ${counter.name} counter`" @click="changeCounter(card, counter, -1)">−</button>
                      <button type="button" :disabled="!canUseLiveGameActions" :aria-label="`Add one ${counter.name} counter`" @click="changeCounter(card, counter, 1)">+</button>
                    </div>
                  </div>
                </details>
              </article>
            </div>
          </div>
          <p v-else-if="zone.key !== 'combat'" class="zone-empty">{{ zone.key === "hand" ? "Your hand appears here." : "Drop cards here." }}</p>
        </section>

        <section
          class="card-preview-zone"
          :class="{ 'is-pinned': pinnedCardId, 'has-combat-inspector': focusedCombatAttacker }"
          aria-label="Card preview"
        >
          <header class="zone-heading"><h3>Card inspector</h3></header>
          <div v-if="focusedCard" class="preview-frame" :class="{ 'has-combat-details': focusedCombatAttacker }">
            <div v-if="focusedCard.faceDown" class="preview-card-back" role="img" aria-label="Face-down card">✳</div>
            <img
              v-else-if="displayedFace(focusedCard).imageUrl"
              class="preview-card-image"
              :src="displayedFace(focusedCard).imageUrl"
              :alt="displayedFace(focusedCard).name || focusedCard.name"
            />
            <p v-else-if="!focusedCard.faceDown" class="preview-empty">No image available.</p>
            <button
              v-if="pinnedCardId"
              class="preview-close"
              type="button"
              aria-label="Close card preview"
              @click="closePreview"
            >
              ×
            </button>
          </div>
          <section v-if="focusedCombatAttacker" class="preview-combat-details" aria-label="Combat assignment">
            <p v-if="focusedCard.gameId !== focusedCombatAttacker.gameId"><strong>Blocking:</strong> {{ focusedCombatAttacker.name }}</p>
            <p v-if="focusedCombatAttacker.damageAssignment">
              <strong>Target:</strong> {{ attackTargetLabel(focusedCombatAttacker) }} · {{ focusedCombatAttacker.damageAssignment.targetAmount }} damage
            </p>
            <p v-else><strong>Target:</strong> {{ attackTargetLabel(focusedCombatAttacker) }} · damage not assigned</p>
            <ul v-if="blockersFor(focusedCombatAttacker).length">
              <li v-for="blocker in blockersFor(focusedCombatAttacker)" :key="blocker.gameId">
                {{ blocker.name }} · {{ assignedDamageToBlocker(focusedCombatAttacker, blocker) }} damage
              </li>
            </ul>
          </section>
          <p v-if="!focusedCard" class="preview-empty">Hover a card or select a combat badge to view it here.</p>
          <button
            v-if="pinnedCardId && focusedCard && !focusedCard.faceDown && hasOracleText(focusedCard)"
            class="preview-explain-button"
            type="button"
            :disabled="isExplainingCard"
            @click="explainCard(focusedCard)"
          >Explain rules</button>
        </section>
      </section>

      <div class="combat-drop-target" :class="{ 'is-active': draggedCardId }" role="region" aria-label="Combat drop zone" @dragover.prevent @drop.prevent="dropOnCombat($event)">
        <span>Combat</span>
      </div>
    </main>

    <dialog
      ref="untapDialog"
      class="online-room-dialog untap-dialog"
      aria-labelledby="untap-title"
      @cancel.prevent="cancelUntapSelection"
    >
      <div class="online-room-dialog-content">
        <p class="player-kicker">UNTAP STEP</p>
        <h2 id="untap-title">Choose permanents to untap</h2>
        <p class="untap-description">All tapped permanents are selected. Unselect any that should remain tapped.</p>
        <div class="untap-card-list">
          <label v-for="card in untapPromptCards" :key="card.gameId" class="untap-card-row">
            <input
              type="checkbox"
              :checked="selectedUntapCardIds.includes(card.gameId)"
              @change="toggleUntapSelection(card.gameId)"
            />
            <img v-if="!card.faceDown && displayedFace(card).imageUrl" :src="displayedFace(card).imageUrl" alt="" />
            <span v-else class="untap-card-placeholder" aria-hidden="true">Face-down</span>
            <span class="untap-card-details">
              <strong>{{ card.faceDown ? "Face-down permanent" : displayedFace(card).name || card.name }}</strong>
              <small>{{ card.typeLine }}</small>
            </span>
          </label>
        </div>
        <div class="untap-actions">
          <button
            type="button"
            :disabled="isLiveGame && (isLiveFlowBusy || isUndoPending)"
            @click="isLiveGame ? confirmLiveUntapSelection() : confirmUntapSelection()"
          >Untap selected and continue</button>
          <button type="button" class="online-cancel-button" @click="cancelUntapSelection">Stay in untap step</button>
        </div>
      </div>
    </dialog>

    <dialog ref="cardExplanationDialog" class="online-room-dialog card-explanation-dialog" aria-labelledby="card-explanation-title">
      <div class="online-room-dialog-content">
        <p class="player-kicker">AI CARD RULES</p>
        <h2 id="card-explanation-title">Card explanation</h2>
        <p v-if="isExplainingCard" class="card-explanation-status" role="status">Reading the card rules…</p>
        <p v-else-if="cardExplanationError" class="card-explanation-error" role="alert">{{ cardExplanationError }}</p>
        <div v-else class="card-explanation-text" v-html="formattedCardExplanation"></div>
        <small>AI explanations can be incomplete. Check the card's Oracle text and official rules for a ruling.</small>
        <button type="button" class="online-cancel-button" @click="cardExplanationDialog?.close()">Close</button>
      </div>
    </dialog>

    <dialog ref="lifeHistoryDialog" class="online-room-dialog life-history-dialog" aria-labelledby="life-history-title">
      <div class="online-room-dialog-content">
        <p class="player-kicker">GAME LOG</p>
        <h2 id="life-history-title">Life history</h2>
        <ol v-if="lifeHistory.length" class="life-history-list">
          <li v-for="entry in lifeHistory" :key="entry.id">
            <time :datetime="new Date(entry.changedAt).toISOString()">{{ formatLifeHistoryTime(entry.changedAt) }}</time>
            <strong>{{ entry.change > 0 ? `+${entry.change}` : entry.change }}</strong>
          </li>
        </ol>
        <p v-else class="life-history-empty">No life changes recorded yet.</p>
        <small class="life-history-note">Life changes are recorded after 5 seconds without another adjustment. Negative values are life lost; positive values are life gained.</small>
        <button type="button" class="online-cancel-button" @click="lifeHistoryDialog?.close()">Close</button>
      </div>
    </dialog>

    <dialog
      ref="librarySearchDialog"
      class="online-room-dialog library-search-dialog"
      aria-labelledby="library-search-title"
      @cancel.prevent="cancelLibrarySearch"
    >
      <div class="online-room-dialog-content library-search-content">
        <p class="player-kicker">LIBRARY SEARCH · {{ librarySearchResults.length }} CARDS</p>
        <div class="library-search-heading">
          <h2 id="library-search-title">Choose cards to move</h2>
          <button type="button" class="library-search-close" aria-label="Close library search" :disabled="isLibrarySearchBusy" @click="cancelLibrarySearch">×</button>
        </div>
        <div class="library-search-toolbar">
          <label class="sr-only" for="library-search-query">Filter library cards</label>
          <input id="library-search-query" v-model="librarySearchQuery" type="search" placeholder="Filter by name, type, or rules text" />
          <span>{{ selectedLibrarySearchCount }} selected</span>
        </div>
        <p v-if="librarySearchError" class="token-search-error" role="alert">{{ librarySearchError }}</p>
        <p v-else-if="!filteredLibrarySearchResults.length" class="library-search-empty">No cards match this filter.</p>
        <div v-else class="library-search-grid">
          <article
            v-for="card in filteredLibrarySearchResults"
            :key="card.gameId"
            class="library-search-card"
            :class="{ 'is-selected': card.selected }"
            @mouseenter="showCardHoverPreview(card, $event)"
            @mouseleave="clearCardHoverPreview(card, $event)"
            @mousemove="moveCardHoverPreview"
            @focusin="showCardHoverPreview(card, $event)"
            @focusout="clearCardHoverPreview(card, $event)"
          >
            <button
              type="button"
              class="library-search-card-select"
              :aria-pressed="card.selected"
              @click="card.selected = !card.selected"
            >
              <img v-if="card.imageUrl" :src="card.imageUrl" :alt="card.name" loading="lazy" />
              <span v-else class="library-search-card-placeholder" aria-hidden="true">No image</span>
              <strong>{{ card.name }}</strong>
              <small>{{ card.typeLine }}</small>
            </button>
            <label v-if="card.selected" class="library-search-destination">
              Move to
              <select v-model="card.destination" :disabled="isLibrarySearchBusy || isUndoPending">
                <option
                  v-for="destination in availableZoneDefinitions.filter(({ key }) => key !== 'library')"
                  :key="destination.key"
                  :value="destination.key"
                  :disabled="!canMoveCardToZone(card, destination.key)"
                >{{ destination.label }}</option>
              </select>
            </label>
          </article>
        </div>
        <div
          v-if="hoveredCardPreview?.imageUrl"
          class="library-search-hover-preview"
          :class="{
            'is-left-of-cursor': cardPreviewPosition.left,
            'is-above-cursor': cardPreviewPosition.above
          }"
          :style="{
            '--cursor-x': `${cardPreviewPosition.x}px`,
            '--cursor-y': `${cardPreviewPosition.y}px`
          }"
          aria-hidden="true"
        >
          <img :src="hoveredCardPreview.imageUrl" alt="" />
        </div>
        <div class="library-search-actions">
          <button type="button" :disabled="!selectedLibrarySearchCount || isLibrarySearchBusy || isUndoPending" @click="resolveLibrarySearch">
            {{ isLibrarySearchBusy ? "Moving cards…" : `Move ${selectedLibrarySearchCount} selected` }}
          </button>
          <button type="button" class="online-cancel-button" :disabled="isLibrarySearchBusy" @click="cancelLibrarySearch">Cancel</button>
        </div>
      </div>
    </dialog>

    <dialog
      ref="libraryActionDialog"
      class="online-room-dialog library-action-dialog"
      aria-labelledby="library-action-title"
      @cancel.prevent="cancelLibraryAction"
    >
      <div v-if="pendingLibraryAction" class="online-room-dialog-content">
        <p class="player-kicker">{{ pendingLibraryAction.method === "scry" ? "SCRY" : "SURVEIL" }} {{ pendingLibraryAction.cards.length }}</p>
        <h2 id="library-action-title">Choose where each card goes</h2>
        <div class="library-action-card-list">
          <article
            v-for="(card, index) in pendingLibraryAction.cards"
            :key="card.gameId"
            class="library-action-card"
            @mouseenter="showCardHoverPreview(card, $event)"
            @mouseleave="clearCardHoverPreview(card, $event)"
            @mousemove="moveCardHoverPreview"
            @focusin="showCardHoverPreview(card, $event)"
            @focusout="clearCardHoverPreview(card, $event)"
          >
            <img v-if="card.imageUrl" class="library-action-card-image" :src="card.imageUrl" :alt="card.name" />
            <div class="library-action-card-details">
              <h3>{{ index + 1 }}. {{ card.name }}</h3>
              <p>{{ card.typeLine }}</p>
              <div class="library-action-choices">
                <button type="button" :aria-pressed="card.destination === 'top'" :disabled="isLibraryActionBusy || isUndoPending" @click="card.destination = 'top'">Keep on top</button>
                <button
                  v-if="pendingLibraryAction.method === 'scry'"
                  type="button"
                  :aria-pressed="card.destination === 'bottom'"
                  :disabled="isLibraryActionBusy || isUndoPending"
                  @click="card.destination = 'bottom'"
                >Put on bottom</button>
                <button
                  v-else
                  type="button"
                  :aria-pressed="card.destination === 'graveyard'"
                  :disabled="isLibraryActionBusy || isUndoPending"
                  @click="card.destination = 'graveyard'"
                >Put in graveyard</button>
              </div>
            </div>
          </article>
        </div>
        <div
          v-if="hoveredCardPreview?.imageUrl"
          class="library-search-hover-preview"
          :class="{
            'is-left-of-cursor': cardPreviewPosition.left,
            'is-above-cursor': cardPreviewPosition.above
          }"
          :style="{
            '--cursor-x': `${cardPreviewPosition.x}px`,
            '--cursor-y': `${cardPreviewPosition.y}px`
          }"
          aria-hidden="true"
        >
          <img :src="hoveredCardPreview.imageUrl" alt="" />
        </div>
        <div class="library-action-choices">
          <button type="button" :disabled="isLibraryActionBusy || isUndoPending" @click="resolveLibraryAction">Confirm</button>
          <button type="button" class="online-cancel-button" :disabled="isLibraryActionBusy" @click="cancelLibraryAction">Cancel</button>
        </div>
      </div>
    </dialog>

    <dialog
      ref="tokenDialog"
      class="online-room-dialog token-dialog"
      aria-labelledby="token-dialog-title"
      @cancel.prevent="tokenDialog?.close()"
    >
      <div class="online-room-dialog-content">
        <p class="player-kicker">PLAYTEST TOOL</p>
        <h2 id="token-dialog-title">Add a token</h2>
        <form class="token-search-form" @submit.prevent="searchTokens">
          <label class="sr-only" for="token-search">Search tokens</label>
          <input id="token-search" v-model="tokenSearchQuery" maxlength="180" placeholder="Search token names…" />
          <button type="submit" :disabled="isSearchingTokens || !tokenSearchQuery.trim()">
            {{ isSearchingTokens ? "Searching…" : "Search" }}
          </button>
        </form>
        <label for="token-quantity">Quantity (1–20)</label>
        <input id="token-quantity" v-model.number="tokenQuantity" type="number" min="1" max="20" step="1" :disabled="isCreatingToken" />
        <p v-if="tokenSearchError" class="token-search-error" role="status">{{ tokenSearchError }}</p>
        <p v-else-if="!tokenSearchResults.length" class="token-search-hint">Search by token name or type.</p>
        <div v-if="tokenSearchResults.length" class="token-search-results" aria-label="Token search results">
          <div
            v-for="card in tokenSearchResults"
            :key="card.id"
            class="token-search-result"
            @mouseenter="showCardHoverPreview(card, $event)"
            @mouseleave="clearCardHoverPreview(card, $event)"
            @mousemove="moveCardHoverPreview"
            @focusin="showCardHoverPreview(card, $event)"
            @focusout="clearCardHoverPreview(card, $event)"
          >
            <img v-if="card.imageUrl" :src="card.imageUrl" :alt="card.name" loading="lazy" />
            <span v-else class="token-search-placeholder" aria-hidden="true">✳</span>
            <div>
              <strong>{{ card.name }}</strong>
              <small>{{ card.type_line }}</small>
            </div>
            <button type="button" :disabled="isCreatingToken || !canUseLiveGameActions" :aria-label="`Add ${card.name} token`" @click="createToken(card)">
              {{ isCreatingToken ? "Adding…" : "Add" }}
            </button>
          </div>
        </div>
        <div
          v-if="hoveredCardPreview?.imageUrl"
          class="library-search-hover-preview"
          :class="{
            'is-left-of-cursor': cardPreviewPosition.left,
            'is-above-cursor': cardPreviewPosition.above
          }"
          :style="{
            '--cursor-x': `${cardPreviewPosition.x}px`,
            '--cursor-y': `${cardPreviewPosition.y}px`
          }"
          aria-hidden="true"
        >
          <img :src="hoveredCardPreview.imageUrl" alt="" />
        </div>
        <button type="button" class="online-cancel-button" :disabled="isCreatingToken" @click="tokenDialog?.close()">Cancel</button>
      </div>
    </dialog>

    <dialog ref="gameResultDialog" class="game-result-dialog" @cancel.prevent>
      <div class="game-result-content">
        <p class="player-kicker">ONLINE PLAYTEST COMPLETE</p>
        <h2>{{ gameResult?.outcome === "draw" ? "Draw" : "Game over" }}</h2>
        <template v-if="gameResult?.outcome === 'draw'">
          <p>Both players fell below 1 life.</p>
        </template>
        <template v-else-if="gameResult">
          <p><strong>Winner:</strong> {{ gameResult.winner.username }} · {{ gameResult.winner.deckName }}</p>
          <p><strong>Loser:</strong> {{ gameResult.loser.username }} · {{ gameResult.loser.deckName }}</p>
        </template>
        <button type="button" @click="dismissGameResult">Continue playtesting</button>
      </div>
    </dialog>

    <dialog ref="liveDialog" class="online-room-dialog" @cancel.prevent>
      <div class="online-room-dialog-content">
        <p class="player-kicker">ONLINE PLAYTEST</p>
        <h2>Play with a friend</h2>
        <p class="online-player-name">Playing as <strong>{{ localPlayer?.username }}</strong></p>

        <template v-if="!multiplayerRoom">
          <div v-if="resumableRoom" class="online-room-status">
            <p>You already have an active online game.</p>
            <button type="button" :disabled="!isLiveConnected || isLiveBusy" @click="reconnectLiveRoom">
              {{ isLiveBusy ? "Reconnecting…" : `Reconnect to room ${resumableRoom.code}` }}
            </button>
          </div>
          <label for="online-format">Game format</label>
          <select id="online-format" v-model="liveFormat">
            <option value="constructed">Constructed</option>
            <option value="commander">Commander</option>
          </select>
          <label for="online-deck">Your saved deck</label>
          <select id="online-deck" v-model="liveDeckId" :disabled="!localDecks.length">
            <option value="">Choose a compatible saved deck…</option>
            <option v-for="savedDeck in availableOnlineDecks" :key="savedDeck._id" :value="savedDeck._id">
              {{ savedDeck.name }}
            </option>
          </select>
          <small v-if="localDecks.length && !availableOnlineDecks.length">No saved decks match this format.</small>
          <button type="button" :disabled="!isLiveConnected || isLiveBusy || !selectedLiveDeckCompatible" @click="createLiveRoom">
            {{ isLiveBusy ? "Creating…" : "Create room" }}
          </button>

          <div class="online-room-divider"><span>OR JOIN A ROOM</span></div>
          <label for="online-room-code">Room code</label>
          <input id="online-room-code" v-model="liveInviteCode" maxlength="8" autocomplete="off" placeholder="A1B2C3D4" />
          <button type="button" :disabled="!isLiveConnected || isLiveBusy" @click="joinLiveRoom">
            {{ isLiveBusy ? "Joining…" : "Join room" }}
          </button>
          <small v-if="!localDecks.length">Save a deck before starting an online game.</small>
          <div v-if="recentPlayers.length" class="online-recent">
            <span>PLAYERS YOU'VE PLAYED</span>
            <strong v-for="player in recentPlayers" :key="player.id">{{ player.username }}</strong>
          </div>
          <button type="button" class="online-cancel-button" @click="closeOnlineLobby">Back to playtest</button>
        </template>

        <template v-else>
          <div class="online-room-code">
            <span>ROOM CODE</span>
            <strong>{{ multiplayerRoom.code }}</strong>
            <button type="button" @click="copyLiveRoomCode">Copy</button>
          </div>
          <p class="online-room-status">Format: {{ multiplayerRoom.format === "commander" ? "Commander" : "Constructed" }}</p>
          <div v-if="liveOwnPlayer && !liveOwnPlayer.deckName" class="online-opponent-deck">
            <p>{{ liveOpponent?.username || "The host" }} is ready. Choose your deck to start.</p>
            <label for="joiner-deck">Your saved deck</label>
            <select id="joiner-deck" v-model="liveDeckId" :disabled="!localDecks.length">
              <option value="">Choose a compatible saved deck…</option>
              <option v-for="savedDeck in availableOnlineDecks" :key="savedDeck._id" :value="savedDeck._id">
                {{ savedDeck.name }}
              </option>
            </select>
            <small v-if="localDecks.length && !availableOnlineDecks.length">No saved decks match this format.</small>
            <button type="button" :disabled="isLiveBusy || !selectedLiveDeckCompatible" @click="chooseLiveDeck">
              {{ isLiveBusy ? "Starting…" : "Choose deck & start" }}
            </button>
          </div>
          <p v-else-if="!liveOpponent" class="online-room-status">Waiting for an opponent to join…</p>
          <p v-else-if="!liveOpponent.deckName" class="online-room-status">Waiting for {{ liveOpponent.username }} to choose a deck…</p>
          <p v-else class="online-room-status">Starting the shared board…</p>
          <button class="online-leave-button" type="button" @click="leaveLiveRoom">Leave room</button>
        </template>

        <p v-if="opponentError" class="online-room-error" role="alert">{{ opponentError }}</p>
      </div>
    </dialog>
  </div>
</template>
