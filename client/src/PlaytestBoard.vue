<script setup>
import { computed, onMounted, ref } from "vue";
import { getPlayerDeck, getPlayerDecks, getPlayers } from "./api";

const props = defineProps({
  deck: { type: Object, required: true },
  localDecks: { type: Array, default: () => [] },
  localPlayer: { type: Object, default: null },
  isAuthenticated: { type: Boolean, default: false }
});

defineEmits(["exit"]);

const zoneDefinitions = [
  { key: "library", label: "Library" },
  { key: "hand", label: "Hand" },
  { key: "battlefield", label: "Battlefield" },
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
function createGameCard(card, owner) {
  return {
    ...card,
    gameId: `${card.scryfallId}-${nextCardId++}`,
    owner,
    groupId: null,
    groupOrder: null,
    faceIndex: card.faceIndex || 0,
    faceDown: false,
    tapped: false,
    counters: [],
    counterDraft: "+1/+1"
  };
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
const opponentLibrary = ref([]);
const cardsInZones = ref(initialDeckState.commanderCards);
const localDeck = ref(props.deck);
const selectedLocalDeckId = ref(props.deck.id || "");
const life = ref(20);
const draggedCardId = ref(null);
const groupSelection = ref(null);
const focusedCard = ref(null);
const pinnedCardId = ref(null);
const opponentPlayers = ref([]);
const selectedOpponentId = ref("");
const opponentDecks = ref([]);
const selectedOpponentDeckId = ref("");
const opponentDeck = ref(null);
const format = ref(initialDeckState.commanderCards.length ? "commander" : "constructed");
const isLoadingLocalDeck = ref(false);
const isLoadingOpponents = ref(false);
const isLoadingOpponentDecks = ref(false);
const isLoadingOpponentDeck = ref(false);
const opponentError = ref("");

const zones = computed(() => zoneDefinitions.map((zone) => ({
  ...zone,
  cards: cardsInZones.value.filter((card) => card.zone === zone.key),
  entries: groupZoneCards(cardsInZones.value.filter((card) => card.zone === zone.key))
})));
const showCommanderZones = computed(() => format.value === "commander" || cardsInZones.value.some((card) =>
  card.zone === "command" || card.zone === "opponent-command"
));
const localZones = computed(() => zones.value.filter((zone) =>
  !zone.key.startsWith("opponent-") && (zone.key !== "command" || showCommanderZones.value)
));
const availableZoneDefinitions = computed(() => zoneDefinitions.filter((zone) =>
  !["command", "opponent-command"].includes(zone.key) || showCommanderZones.value
));
const opponentZones = computed(() => zones.value.filter((zone) =>
  zone.key.startsWith("opponent-") && (zone.key !== "opponent-command" || showCommanderZones.value)
));
const localDeckOptions = computed(() => props.localDecks.map((deck) => ({
  id: deck._id,
  name: deck.name,
  ownerId: deck.ownerId || props.localPlayer?.id,
  ownerUsername: props.localPlayer?.username
})));
const playtestDecks = computed(() => [...localDeckOptions.value, ...opponentDecks.value]);
const selectedOpponent = computed(() =>
  opponentPlayers.value.find((player) => player.id === selectedOpponentId.value)
);
const selectedGroupCard = computed(() => cardsInZones.value.find((card) => card.gameId === groupSelection.value));

onMounted(loadOpponentPlayers);

function removePlayerCards(owner) {
  const removedCards = cardsInZones.value.filter((card) => card.owner === owner);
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
  removePlayerCards("local");
  isLoadingLocalDeck.value = false;
  opponentError.value = "";
  if (!deckId) return;

  isLoadingLocalDeck.value = true;
  try {
    const deckOption = playtestDecks.value.find((option) => option.id === deckId);
    if (!deckOption?.ownerId) {
      opponentError.value = "That deck is no longer available for the selected players.";
      return;
    }
    const deck = await getPlayerDeck(deckOption.ownerId, deckId);
    if (selectedLocalDeckId.value !== deckId) return;
    localDeck.value = deck;
    const deckState = createDeckState(deck.cards);
    library.value = deckState.library;
    cardsInZones.value.push(...deckState.commanderCards);
    if (deckState.commanderCards.length) format.value = "commander";
  } catch (caught) {
    if (selectedLocalDeckId.value === deckId) {
      opponentError.value = `Couldn't load your deck: ${caught.message}`;
    }
  } finally {
    if (selectedLocalDeckId.value === deckId) isLoadingLocalDeck.value = false;
  }
}

async function loadOpponentPlayers() {
  if (!props.isAuthenticated) return;
  isLoadingOpponents.value = true;
  opponentError.value = "";
  try {
    opponentPlayers.value = await getPlayers();
  } catch (caught) {
    opponentError.value = `Couldn't load players: ${caught.message}`;
  } finally {
    isLoadingOpponents.value = false;
  }
}

async function selectOpponent(playerId) {
  const previousOpponentId = selectedOpponentId.value;
  const localDeckIsOwn = localDeckOptions.value.some((deckOption) =>
    deckOption.id === selectedLocalDeckId.value
  );
  const selectedLocalDeckOption = playtestDecks.value.find((deckOption) =>
    deckOption.id === selectedLocalDeckId.value
  );

  selectedOpponentId.value = playerId;
  opponentDecks.value = [];
  selectedOpponentDeckId.value = "";
  opponentDeck.value = null;
  opponentLibrary.value = [];
  removePlayerCards("opponent");
  isLoadingOpponentDecks.value = false;
  isLoadingOpponentDeck.value = false;
  opponentError.value = "";

  if (
    selectedLocalDeckId.value &&
    !localDeckIsOwn &&
    selectedLocalDeckOption?.ownerId !== playerId &&
    previousOpponentId !== playerId
  ) {
    selectedLocalDeckId.value = "";
    localDeck.value = null;
    library.value = [];
    removePlayerCards("local");
  }
  if (!playerId) return;

  isLoadingOpponentDecks.value = true;
  try {
    const decks = await getPlayerDecks(playerId);
    if (selectedOpponentId.value === playerId) {
      const player = opponentPlayers.value.find((item) => item.id === playerId);
      opponentDecks.value = decks.map((deck) => ({
        ...deck,
        ownerId: playerId,
        ownerUsername: player?.username
      }));
    }
  } catch (caught) {
    if (selectedOpponentId.value === playerId) {
      opponentError.value = `Couldn't load this player's decks: ${caught.message}`;
    }
  } finally {
    if (selectedOpponentId.value === playerId) isLoadingOpponentDecks.value = false;
  }
}

function selectOpponentDeck(deckId) {
  if (deckId && deckId === selectedLocalDeckId.value) {
    opponentError.value = "Each player must choose a different deck.";
    return;
  }
  selectedOpponentDeckId.value = deckId;
  opponentDeck.value = null;
  opponentLibrary.value = [];
  removePlayerCards("opponent");
  isLoadingOpponentDeck.value = false;
  opponentError.value = "";
}

async function loadOpponentDeck() {
  const deckId = selectedOpponentDeckId.value;
  const deckOption = playtestDecks.value.find((option) => option.id === deckId);
  if (!deckId || !deckOption?.ownerId) {
    opponentError.value = "Choose a deck owned by you or the selected opponent.";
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
    if (deckState.commanderCards.length) format.value = "commander";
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
      imageUrl: face.imageUrl || card.imageUrl
    };
  }
  return {
    name: card.name,
    imageUrl: card.imageUrl,
    typeLine: card.typeLine,
    oracleText: card.oracleText
  };
}

function drawCard(destination = "hand", source = library) {
  const card = source.value.at(-1);
  if (!card) return;
  for (const groupCard of getGroupMembers(card)) {
    removeCardFromCollections(groupCard);
    groupCard.zone = destination;
    cardsInZones.value.push(groupCard);
  }
}

function drawStartingHand() {
  for (let count = 0; count < 7 && library.value.length; count += 1) {
    drawCard();
  }
}

function millCard() {
  drawCard("graveyard");
}

function shuffleLibrary(source = library) {
  shuffleCards(source.value);
}

function shuffleOpponentLibrary() {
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
  drawCard("opponent-hand", opponentLibrary);
}

function drawOpponentStartingHand() {
  for (let count = 0; count < 7 && opponentLibrary.value.length; count += 1) {
    drawOpponentCard();
  }
}

function millOpponentCard() {
  drawCard("opponent-graveyard", opponentLibrary);
}

function moveCard(card, zone) {
  if (!cardsInZones.value.includes(card)) return;
  const groupCards = getGroupMembers(card);
  if (groupCards.includes(groupSelection.value)) groupSelection.value = null;

  for (const movedCard of groupCards) {
    removeCardFromCollections(movedCard);
    if (zone === "library") {
      delete movedCard.zone;
      library.value.push(movedCard);
    } else {
      movedCard.zone = zone;
      cardsInZones.value.push(movedCard);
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

function dropOnZone(zone) {
  const card = cardsInZones.value.find((item) => item.gameId === draggedCardId.value);
  if (card) moveCard(card, zone);
  draggedCardId.value = null;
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
  if (!firstCard || !secondCard) {
    groupSelection.value = null;
    return;
  }
  if (firstCard.groupId && firstCard.groupId === secondCard.groupId && firstCard.zone === secondCard.zone) {
    groupSelection.value = null;
    return;
  }

  removeCardFromGroup(firstCard);
  firstCard.zone = secondCard.zone;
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

function dropOnCard(card) {
  groupCards(draggedCardId.value, card.gameId);
  draggedCardId.value = null;
}

function ungroupCard(card, event) {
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

function closePreview() {
  focusedCard.value = null;
  pinnedCardId.value = null;
}

function addCounter(card) {
  const name = card.counterDraft.trim();
  if (!name) return;
  const existing = card.counters.find((counter) => counter.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    existing.count += 1;
  } else {
    card.counters.push({ name, count: 1 });
  }
}

function changeCounter(card, counter, amount) {
  counter.count += amount;
  if (counter.count <= 0) {
    card.counters = card.counters.filter((item) => item !== counter);
  }
}
</script>

<template>
  <div class="playtest-shell">
    <div class="playtest-floating">
      <button class="back-to-deck" type="button" @click="$emit('exit')">← Deck builder</button>
      <div class="playtest-title">
        <span>LOCAL PLAYTEST · LOCAL ONLY</span>
        <strong>{{ localDeck?.name || "No local deck loaded" }}</strong>
      </div>
    </div>
    <p v-if="selectedGroupCard" class="sr-only" role="status">
      {{ selectedGroupCard.name }} selected. Choose another card's group action, or cancel from this card's action menu.
    </p>

    <main class="game-table" :class="{ 'commander-format': showCommanderZones }">
      <section class="opponent-half" aria-label="Remote player area">
        <div class="opponent-heading">
          <div>
            <span class="player-kicker">OPPONENT</span>
            <h2>Opponent board</h2>
          </div>
          <span class="waiting-badge"><span></span> {{ selectedOpponent?.username || "Not connected" }}</span>
          <div class="opponent-controls">
            <select
              aria-label="Choose opponent"
              :value="selectedOpponentId"
              :disabled="!isAuthenticated || isLoadingOpponents || !opponentPlayers.length"
              @change="selectOpponent($event.target.value)"
            >
              <option value="">
                {{ !isAuthenticated ? "Sign in to choose an opponent" : isLoadingOpponents ? "Loading players…" : opponentPlayers.length ? "Choose an opponent…" : "No other players available" }}
              </option>
              <option v-for="player in opponentPlayers" :key="player.id" :value="player.id">{{ player.username }}</option>
            </select>
            <select
              aria-label="Choose opponent deck"
              :value="selectedOpponentDeckId"
              :disabled="!isAuthenticated || isLoadingOpponentDecks || !playtestDecks.length"
              @change="selectOpponentDeck($event.target.value)"
            >
              <option value="">
                {{ !isAuthenticated ? "Sign in to load decks" : isLoadingOpponentDecks ? "Loading decks…" : playtestDecks.length ? "Choose a deck…" : selectedOpponentId ? "No saved decks" : "Choose an opponent first" }}
              </option>
              <option
                v-for="deckOption in playtestDecks"
                :key="deckOption.id"
                :value="deckOption.id"
                :disabled="deckOption.id === selectedLocalDeckId"
              >
                {{ deckOption.name }} · {{ deckOption.ownerUsername }}
              </option>
            </select>
            <button
              type="button"
              :disabled="!selectedOpponentDeckId || isLoadingOpponentDeck || opponentDeck?.id === selectedOpponentDeckId"
              @click="loadOpponentDeck"
            >
              {{ isLoadingOpponentDeck ? "Loading…" : opponentDeck?.id === selectedOpponentDeckId ? "Loaded" : "Load deck" }}
            </button>
          </div>
          <div class="format-toggle" role="group" aria-label="Playtest format">
            <span class="format-label">FORMAT</span>
            <button type="button" :aria-pressed="format === 'constructed'" @click="format = 'constructed'">Constructed</button>
            <button type="button" :aria-pressed="format === 'commander'" @click="format = 'commander'">Commander</button>
          </div>
          <span v-if="opponentError" class="opponent-error" role="alert">{{ opponentError }}</span>
        </div>

        <div class="opponent-board">
          <section class="opponent-library" aria-label="Opponent library hidden">
            <div class="opponent-card-back" aria-hidden="true">✳</div>
            <span>{{ opponentDeck ? opponentDeck.name : "Library · hidden" }}</span>
            <span v-if="opponentDeck" class="opponent-library-count">{{ opponentLibrary.length }} cards loaded</span>
            <div class="library-actions opponent-library-actions">
              <button type="button" :disabled="!opponentLibrary.length" @click="drawOpponentCard()">Draw</button>
              <button type="button" :disabled="!opponentLibrary.length" @click="drawOpponentStartingHand()">Draw 7</button>
              <button type="button" :disabled="!opponentLibrary.length" @click="millOpponentCard()">Mill</button>
              <button type="button" :disabled="opponentLibrary.length < 2" @click="shuffleOpponentLibrary">Shuffle</button>
            </div>
            <div class="opponent-life" aria-label="Opponent life total unavailable">— <span>LIFE</span></div>
          </section>

          <section
            v-for="zone in opponentZones"
            :key="zone.key"
            class="opponent-zone"
            :class="`zone-${zone.key}`"
            :aria-label="zone.label"
            @dragover.prevent
            @drop.prevent="dropOnZone(zone.key)"
          >
            <header class="zone-heading">
              <h3>{{ zone.label.replace("Opponent ", "") }}</h3>
              <span>{{ zone.cards.length }}</span>
            </header>

            <div v-if="zone.cards.length" class="opponent-zone-cards">
              <div
                v-for="entry in zone.entries"
                :key="entry.key"
                class="card-group"
                :class="{ 'is-card-group': entry.groupId }"
                :role="entry.groupId ? 'group' : null"
                :aria-label="entry.groupId ? `${entry.cards.length} grouped cards` : undefined"
                :style="entry.groupId ? { '--stacked-card-count': entry.cards.length - 1 } : undefined"
              >
                <article
                  v-for="(card, index) in entry.displayCards"
                  :key="card.gameId"
                  class="game-card opponent-game-card"
                  :class="{
                    'game-card-tapped': card.tapped,
                    'is-group-selected': groupSelection === card.gameId,
                    'is-grouped-card': entry.groupId && card.gameId !== entry.mainCard.gameId,
                    'is-group-main-card': entry.groupId && card.gameId === entry.mainCard.gameId
                  }"
                  :style="entry.groupId ? {
                    '--stack-index': index,
                    zIndex: card.gameId === entry.mainCard.gameId ? entry.cards.length : index + 1
                  } : undefined"
                  draggable="true"
                  @dragstart="draggedCardId = card.gameId"
                  @dragend="draggedCardId = null"
                  @dragover.prevent.stop
                  @drop.prevent.stop="dropOnCard(card)"
                  @mouseenter="hoverCard(card)"
                  @mouseleave="clearFocusedCard(card)"
                >
                  <button
                    class="game-card-face"
                    :class="{ 'is-face-down': card.faceDown }"
                    type="button"
                    :aria-label="card.faceDown ? 'Inspect face-down card' : `Inspect ${displayedFace(card).name || card.name}`"
                    @click="inspectCard(card)"
                  >
                    <span v-if="card.faceDown" class="face-down-card-back" aria-hidden="true">✳</span>
                    <template v-else>
                      <img v-if="displayedFace(card).imageUrl" class="game-card-image" :src="displayedFace(card).imageUrl" :alt="displayedFace(card).name || card.name" loading="lazy" />
                      <span v-else class="game-card-placeholder" aria-hidden="true">✳</span>
                      <span v-if="!entry.groupId || card.gameId === entry.mainCard.gameId" class="game-card-name">{{ displayedFace(card).name || card.name }}</span>
                    </template>
                    <span v-if="card.counters.length && (!entry.groupId || card.gameId === entry.mainCard.gameId)" class="counter-chips">
                      <span v-for="counter in card.counters" :key="counter.name">{{ counter.name }} · {{ counter.count }}</span>
                    </span>
                  </button>
                  <button
                    v-if="!entry.groupId || card.gameId === entry.mainCard.gameId"
                    class="face-down-toggle"
                    type="button"
                    :aria-label="card.faceDown ? 'Turn face up' : 'Turn face down'"
                    :title="card.faceDown ? 'Turn face up' : 'Turn face down'"
                    @click.stop="card.faceDown = !card.faceDown"
                  >
                    {{ card.faceDown ? "↑" : "↓" }}
                  </button>
                  <details class="game-card-tools">
                    <summary aria-label="Opponent card actions">•••</summary>
                    <button class="tap-button" type="button" @click="card.tapped = !card.tapped">
                      {{ card.tapped ? "Untap" : "Tap" }}
                    </button>
                    <button
                      v-if="entry.groupId && card.gameId !== entry.mainCard.gameId"
                      class="tap-button"
                      type="button"
                      @click="card.faceDown = !card.faceDown"
                    >
                      {{ card.faceDown ? "Turn face up" : "Turn face down" }}
                    </button>
                    <button class="tap-button" type="button" @click="selectCardForGrouping(card, $event)">
                      {{ groupSelection === card.gameId ? "Cancel group selection" : groupSelection ? "Group with selected card" : "Select to group" }}
                    </button>
                    <button v-if="card.groupId" class="tap-button" type="button" @click="ungroupCard(card, $event)">Ungroup</button>
                    <label v-if="!card.faceDown && card.faces?.length > 1" :for="`face-${card.gameId}`">Show face</label>
                    <select
                      v-if="!card.faceDown && card.faces?.length > 1"
                      :id="`face-${card.gameId}`"
                      :value="card.faceIndex || 0"
                      @change="card.faceIndex = Number($event.target.value)"
                    >
                      <option v-for="(face, index) in card.faces" :key="face.name" :value="index">{{ face.name }}</option>
                    </select>
                    <label :for="`move-${card.gameId}`">Move to</label>
                    <select :id="`move-${card.gameId}`" :value="card.zone" @change="moveCard(card, $event.target.value)">
                      <option v-for="destination in availableZoneDefinitions" :key="destination.key" :value="destination.key">
                        {{ destination.label }}
                      </option>
                    </select>
                    <form class="counter-form" @submit.prevent="addCounter(card)">
                      <label :for="`counter-${card.gameId}`">Add a counter</label>
                      <div>
                        <input :id="`counter-${card.gameId}`" v-model="card.counterDraft" maxlength="40" aria-label="Counter name" />
                        <button type="submit">Add</button>
                      </div>
                    </form>
                  </details>
                </article>
              </div>
            </div>
            <p v-else class="opponent-zone-empty">No cards in this zone.</p>
          </section>
        </div>
      </section>

      <section class="game-zones" aria-label="Local player zones">
        <div class="local-player-info">
          <div class="local-avatar" aria-hidden="true">M</div>
          <div class="local-player-name"><span>YOUR SIDE</span><strong>Local player</strong></div>
          <select
            class="local-deck-select"
            aria-label="Choose your deck"
            :value="selectedLocalDeckId"
            :disabled="!isAuthenticated || isLoadingOpponentDecks || isLoadingLocalDeck || !playtestDecks.length"
            @change="selectLocalDeck($event.target.value)"
          >
            <option value="">
              {{ !isAuthenticated ? "Sign in to load decks" : isLoadingOpponentDecks || isLoadingLocalDeck ? "Loading…" : playtestDecks.length ? "Choose your deck…" : selectedOpponentId ? "No saved decks" : "Choose an opponent first" }}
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
          <div class="life-tracker" aria-label="Life total">
            <button type="button" aria-label="Lose one life" @click="life -= 1">−</button>
            <div><strong>{{ life }}</strong><span>LIFE</span></div>
            <button type="button" aria-label="Gain one life" @click="life += 1">+</button>
          </div>
        </div>

        <section
          v-for="zone in localZones"
          :key="zone.key"
          class="game-zone"
          :class="`zone-${zone.key}`"
          :aria-label="zone.label"
          @dragover.prevent
          @drop.prevent="dropOnZone(zone.key)"
        >
          <header class="zone-heading">
            <h3>{{ zone.label }}</h3>
            <span>{{ zone.key === "library" ? library.length : zone.cards.length }}</span>
          </header>

          <div v-if="zone.key === 'library'" class="library-controls">
            <div class="library-stack" aria-hidden="true"><span>✳</span></div>
            <div class="library-actions">
              <button type="button" :disabled="!library.length" @click="drawCard()">Draw</button>
              <button type="button" :disabled="!library.length" @click="drawStartingHand()">Draw 7</button>
              <button type="button" :disabled="!library.length" @click="millCard()">Mill</button>
              <button type="button" :disabled="library.length < 2" @click="shuffleLibrary()">Shuffle</button>
            </div>
          </div>

          <div v-else-if="zone.cards.length" class="zone-cards">
            <div
              v-for="entry in zone.entries"
              :key="entry.key"
              class="card-group"
              :class="{ 'is-card-group': entry.groupId }"
              :role="entry.groupId ? 'group' : null"
              :aria-label="entry.groupId ? `${entry.cards.length} grouped cards` : undefined"
              :style="entry.groupId ? { '--stacked-card-count': entry.cards.length - 1 } : undefined"
            >
              <article
                v-for="(card, index) in entry.displayCards"
                :key="card.gameId"
                class="game-card"
                :class="{
                  'game-card-tapped': card.tapped,
                  'is-group-selected': groupSelection === card.gameId,
                  'is-grouped-card': entry.groupId && card.gameId !== entry.mainCard.gameId,
                  'is-group-main-card': entry.groupId && card.gameId === entry.mainCard.gameId
                }"
                :style="entry.groupId ? {
                  '--stack-index': index,
                  zIndex: card.gameId === entry.mainCard.gameId ? entry.cards.length : index + 1
                } : undefined"
                draggable="true"
                @dragstart="draggedCardId = card.gameId"
                @dragend="draggedCardId = null"
                @dragover.prevent.stop
                @drop.prevent.stop="dropOnCard(card)"
                @mouseenter="hoverCard(card)"
                @mouseleave="clearFocusedCard(card)"
              >
                <button
                  class="game-card-face"
                  :class="{ 'is-face-down': card.faceDown }"
                  type="button"
                  :aria-label="card.faceDown ? 'Inspect face-down card' : `Inspect ${displayedFace(card).name || card.name}`"
                  @click="inspectCard(card)"
                >
                  <span v-if="card.faceDown" class="face-down-card-back" aria-hidden="true">✳</span>
                  <template v-else>
                    <img v-if="displayedFace(card).imageUrl" class="game-card-image" :src="displayedFace(card).imageUrl" :alt="displayedFace(card).name || card.name" loading="lazy" />
                    <span v-else class="game-card-placeholder" aria-hidden="true">✳</span>
                    <span v-if="!entry.groupId || card.gameId === entry.mainCard.gameId" class="game-card-name">{{ displayedFace(card).name || card.name }}</span>
                  </template>
                  <span v-if="card.counters.length && (!entry.groupId || card.gameId === entry.mainCard.gameId)" class="counter-chips">
                    <span v-for="counter in card.counters" :key="counter.name">{{ counter.name }} · {{ counter.count }}</span>
                  </span>
                </button>
                <button
                  v-if="!entry.groupId || card.gameId === entry.mainCard.gameId"
                  class="face-down-toggle"
                  type="button"
                  :aria-label="card.faceDown ? 'Turn face up' : 'Turn face down'"
                  :title="card.faceDown ? 'Turn face up' : 'Turn face down'"
                  @click.stop="card.faceDown = !card.faceDown"
                >
                  {{ card.faceDown ? "↑" : "↓" }}
                </button>
                <details class="game-card-tools">
                  <summary aria-label="Card actions">•••</summary>
                  <button class="tap-button" type="button" @click="card.tapped = !card.tapped">
                    {{ card.tapped ? "Untap" : "Tap" }}
                  </button>
                  <button
                    v-if="entry.groupId && card.gameId !== entry.mainCard.gameId"
                    class="tap-button"
                    type="button"
                    @click="card.faceDown = !card.faceDown"
                  >
                    {{ card.faceDown ? "Turn face up" : "Turn face down" }}
                  </button>
                  <button class="tap-button" type="button" @click="selectCardForGrouping(card, $event)">
                    {{ groupSelection === card.gameId ? "Cancel group selection" : groupSelection ? "Group with selected card" : "Select to group" }}
                  </button>
                  <button v-if="card.groupId" class="tap-button" type="button" @click="ungroupCard(card, $event)">Ungroup</button>
                  <label v-if="!card.faceDown && card.faces?.length > 1" :for="`face-${card.gameId}`">Show face</label>
                  <select
                    v-if="!card.faceDown && card.faces?.length > 1"
                    :id="`face-${card.gameId}`"
                    :value="card.faceIndex || 0"
                    @change="card.faceIndex = Number($event.target.value)"
                  >
                    <option v-for="(face, index) in card.faces" :key="face.name" :value="index">{{ face.name }}</option>
                  </select>
                  <label :for="`move-${card.gameId}`">Move to</label>
                  <select :id="`move-${card.gameId}`" :value="card.zone" @change="moveCard(card, $event.target.value)">
                    <option v-for="destination in availableZoneDefinitions" :key="destination.key" :value="destination.key">
                      {{ destination.label }}
                    </option>
                  </select>
                  <form class="counter-form" @submit.prevent="addCounter(card)">
                    <label :for="`counter-${card.gameId}`">Add a counter</label>
                    <div>
                      <input :id="`counter-${card.gameId}`" v-model="card.counterDraft" maxlength="40" aria-label="Counter name" />
                      <button type="submit">Add</button>
                    </div>
                  </form>
                  <div v-if="card.counters.length" class="counter-list">
                    <div v-for="counter in card.counters" :key="counter.name">
                      <span>{{ counter.name }}: {{ counter.count }}</span>
                      <button type="button" :aria-label="`Remove one ${counter.name} counter`" @click="changeCounter(card, counter, -1)">−</button>
                      <button type="button" :aria-label="`Add one ${counter.name} counter`" @click="changeCounter(card, counter, 1)">+</button>
                    </div>
                  </div>
                </details>
              </article>
            </div>
          </div>
          <p v-else class="zone-empty">{{ zone.key === "hand" ? "Your hand appears here." : "Drop cards here." }}</p>
        </section>

        <section
          class="card-preview-zone"
          :class="{ 'is-pinned': pinnedCardId }"
          aria-label="Card preview"
        >
          <header class="zone-heading"><h3>Card preview</h3></header>
          <div v-if="focusedCard" class="preview-frame">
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
          <p v-else class="preview-empty">Hover a card to view it here.</p>
        </section>
      </section>
    </main>
  </div>
</template>
