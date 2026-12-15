<script setup>
import { computed, onMounted, ref } from "vue";
import { getPlayerDeck, getPlayerDecks, getPlayers } from "./api";

const props = defineProps({
  deck: { type: Object, required: true },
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
function createGameCard(card, owner) {
  return {
    ...card,
    gameId: `${card.scryfallId}-${nextCardId++}`,
    owner,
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

const initialDeckState = createDeckState(props.deck.cards);
const library = ref(initialDeckState.library);
const opponentLibrary = ref([]);
const cardsInZones = ref(initialDeckState.commanderCards);
const life = ref(20);
const draggedCardId = ref(null);
const focusedCard = ref(null);
const pinnedCardId = ref(null);
const opponentPlayers = ref([]);
const selectedOpponentId = ref("");
const opponentDecks = ref([]);
const selectedOpponentDeckId = ref("");
const opponentDeck = ref(null);
const format = ref(initialDeckState.commanderCards.length ? "commander" : "constructed");
const isLoadingOpponents = ref(false);
const isLoadingOpponentDecks = ref(false);
const isLoadingOpponentDeck = ref(false);
const opponentError = ref("");

const zones = computed(() => zoneDefinitions.map((zone) => ({
  ...zone,
  cards: cardsInZones.value.filter((card) => card.zone === zone.key)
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
const selectedOpponent = computed(() => opponentPlayers.value.find((player) => player.id === selectedOpponentId.value));

onMounted(loadOpponentPlayers);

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
  selectedOpponentId.value = playerId;
  opponentDecks.value = [];
  selectedOpponentDeckId.value = "";
  opponentDeck.value = null;
  opponentLibrary.value = [];
  cardsInZones.value = cardsInZones.value.filter((card) => card.owner !== "opponent");
  isLoadingOpponentDecks.value = false;
  isLoadingOpponentDeck.value = false;
  opponentError.value = "";
  if (!playerId) return;

  isLoadingOpponentDecks.value = true;
  try {
    const decks = await getPlayerDecks(playerId);
    if (selectedOpponentId.value === playerId) opponentDecks.value = decks;
  } catch (caught) {
    if (selectedOpponentId.value === playerId) {
      opponentError.value = `Couldn't load this player's decks: ${caught.message}`;
    }
  } finally {
    if (selectedOpponentId.value === playerId) isLoadingOpponentDecks.value = false;
  }
}

function selectOpponentDeck(deckId) {
  selectedOpponentDeckId.value = deckId;
  opponentDeck.value = null;
  opponentLibrary.value = [];
  cardsInZones.value = cardsInZones.value.filter((card) => card.owner !== "opponent");
  isLoadingOpponentDeck.value = false;
  opponentError.value = "";
}

async function loadOpponentDeck() {
  const playerId = selectedOpponentId.value;
  const deckId = selectedOpponentDeckId.value;
  if (!playerId || !deckId) return;

  isLoadingOpponentDeck.value = true;
  opponentError.value = "";
  try {
    const deck = await getPlayerDeck(playerId, deckId);
    if (selectedOpponentId.value !== playerId || selectedOpponentDeckId.value !== deckId) return;
    opponentDeck.value = deck;
    const deckState = createDeckState(deck.cards, "opponent");
    opponentLibrary.value = deckState.library;
    cardsInZones.value.push(...deckState.commanderCards);
    if (deckState.commanderCards.length) format.value = "commander";
  } catch (caught) {
    if (selectedOpponentId.value === playerId && selectedOpponentDeckId.value === deckId) {
      opponentError.value = `Couldn't load this deck: ${caught.message}`;
    }
  } finally {
    if (selectedOpponentId.value === playerId && selectedOpponentDeckId.value === deckId) {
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
  const card = source.value.pop();
  if (!card) return;
  card.zone = destination;
  cardsInZones.value.push(card);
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
  const index = cardsInZones.value.findIndex((item) => item.gameId === card.gameId);
  if (index < 0) return;
  const [movedCard] = cardsInZones.value.splice(index, 1);
  if (zone === "library") {
    delete movedCard.zone;
    library.value.push(movedCard);
    return;
  }
  movedCard.zone = zone;
  cardsInZones.value.push(movedCard);
}

function dropOnZone(zone) {
  const card = cardsInZones.value.find((item) => item.gameId === draggedCardId.value);
  if (card) moveCard(card, zone);
  draggedCardId.value = null;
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
        <strong>{{ deck.name }}</strong>
      </div>
    </div>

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
              v-if="selectedOpponentId"
              aria-label="Choose opponent deck"
              :value="selectedOpponentDeckId"
              :disabled="isLoadingOpponentDecks || !opponentDecks.length"
              @change="selectOpponentDeck($event.target.value)"
            >
              <option value="">
                {{ isLoadingOpponentDecks ? "Loading decks…" : opponentDecks.length ? "Choose a deck…" : "No decks available" }}
              </option>
              <option v-for="deckOption in opponentDecks" :key="deckOption.id" :value="deckOption.id">{{ deckOption.name }}</option>
            </select>
            <button
              v-if="selectedOpponentId"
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
              <article
                v-for="card in zone.cards"
                :key="card.gameId"
                class="game-card opponent-game-card"
                :class="{ 'game-card-tapped': card.tapped }"
                draggable="true"
                @dragstart="draggedCardId = card.gameId"
                @dragend="draggedCardId = null"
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
                    <span class="game-card-name">{{ displayedFace(card).name || card.name }}</span>
                  </template>
                  <span v-if="card.counters.length" class="counter-chips">
                    <span v-for="counter in card.counters" :key="counter.name">{{ counter.name }} · {{ counter.count }}</span>
                  </span>
                </button>
                <button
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
            <p v-else class="opponent-zone-empty">No cards in this zone.</p>
          </section>
        </div>
      </section>

      <section class="game-zones" aria-label="Local player zones">
        <div class="local-player-info">
          <div class="local-avatar" aria-hidden="true">M</div>
          <div class="local-player-name"><span>YOUR SIDE</span><strong>Local player</strong></div>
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
            <article
              v-for="card in zone.cards"
              :key="card.gameId"
              class="game-card"
              :class="{ 'game-card-tapped': card.tapped }"
              draggable="true"
              @dragstart="draggedCardId = card.gameId"
              @dragend="draggedCardId = null"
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
                  <span class="game-card-name">{{ displayedFace(card).name || card.name }}</span>
                </template>
                <span v-if="card.counters.length" class="counter-chips">
                  <span v-for="counter in card.counters" :key="counter.name">{{ counter.name }} · {{ counter.count }}</span>
                </span>
              </button>
              <button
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
