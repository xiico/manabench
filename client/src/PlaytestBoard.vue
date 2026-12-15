<script setup>
import { computed, ref } from "vue";

const props = defineProps({
  deck: { type: Object, required: true }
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
  { key: "opponent-battlefield", label: "Opponent battlefield" },
  { key: "opponent-combat", label: "Opponent combat" },
  { key: "opponent-graveyard", label: "Opponent graveyard" },
  { key: "opponent-exile", label: "Opponent exile" }
];

let nextCardId = 0;
const library = ref(
  props.deck.cards.flatMap((card) =>
    Array.from({ length: card.quantity }, () => ({
      ...card,
      gameId: `${card.scryfallId}-${nextCardId++}`,
      faceIndex: card.faceIndex || 0,
      tapped: false,
      counters: [],
      counterDraft: "+1/+1"
    }))
  )
);
const cardsInZones = ref([]);
const life = ref(20);
const draggedCardId = ref(null);
const focusedCard = ref(null);
const pinnedCardId = ref(null);

const zones = computed(() => zoneDefinitions.map((zone) => ({
  ...zone,
  cards: cardsInZones.value.filter((card) => card.zone === zone.key)
})));
const localZones = computed(() => zones.value.filter((zone) => !zone.key.startsWith("opponent-")));
const opponentZones = computed(() => zones.value.filter((zone) => zone.key.startsWith("opponent-")));

function displayedFace(card) {
  return card.faces?.[card.faceIndex || 0] || {
    name: card.name,
    imageUrl: card.imageUrl,
    typeLine: card.typeLine,
    oracleText: card.oracleText
  };
}

function copyToOpponent(card) {
  if (card.zone?.startsWith("opponent-")) return;
  cardsInZones.value.push({
    ...card,
    gameId: `${card.scryfallId}-${nextCardId++}`,
    zone: "opponent-battlefield",
    counters: card.counters.map((counter) => ({ ...counter }))
  });
}

function drawCard(destination = "hand") {
  const card = library.value.pop();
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

function shuffleLibrary() {
  for (let index = library.value.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [library.value[index], library.value[swapIndex]] = [library.value[swapIndex], library.value[index]];
  }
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
    <header class="playtest-topbar">
      <button class="back-to-deck" type="button" @click="$emit('exit')">← Deck builder</button>
      <div class="playtest-title">
        <span>LOCAL PLAYTEST</span>
        <strong>{{ deck.name }}</strong>
      </div>
      <span class="local-only-badge">Local only</span>
    </header>

    <main class="game-table">
      <section class="opponent-half" aria-label="Remote player area">
        <div class="opponent-heading">
          <div>
            <span class="player-kicker">OPPONENT</span>
            <h2>Opponent board</h2>
          </div>
          <span class="waiting-badge"><span></span> Not connected</span>
          <div class="opponent-life" aria-label="Opponent life total unavailable">— <span>LIFE</span></div>
        </div>

        <div class="opponent-board">
          <section class="opponent-library" aria-label="Opponent library hidden">
            <div class="opponent-card-back" aria-hidden="true">✳</div>
            <span>Library · hidden</span>
          </section>
          <section class="opponent-zone zone-opponent-hand" aria-label="Opponent hand hidden">
            <header class="zone-heading"><h3>Hand</h3><span>hidden</span></header>
            <div class="opponent-hidden-hand">
              <div class="opponent-card-back" aria-hidden="true">✳</div>
              <p>Cards stay hidden.</p>
            </div>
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
                <button class="game-card-face" type="button" :aria-label="`Inspect ${displayedFace(card).name || card.name}`" @click="inspectCard(card)">
                  <img v-if="displayedFace(card).imageUrl" class="game-card-image" :src="displayedFace(card).imageUrl" :alt="displayedFace(card).name || card.name" loading="lazy" />
                  <span v-else class="game-card-placeholder" aria-hidden="true">✳</span>
                  <span class="game-card-name">{{ displayedFace(card).name || card.name }}</span>
                  <span v-if="card.counters.length" class="counter-chips">
                    <span v-for="counter in card.counters" :key="counter.name">{{ counter.name }} · {{ counter.count }}</span>
                  </span>
                </button>
                <details class="game-card-tools">
                  <summary aria-label="Opponent card actions">•••</summary>
                  <button class="tap-button" type="button" @click="card.tapped = !card.tapped">
                    {{ card.tapped ? "Untap" : "Tap" }}
                  </button>
                  <label v-if="card.faces?.length > 1" :for="`face-${card.gameId}`">Show face</label>
                  <select
                    v-if="card.faces?.length > 1"
                    :id="`face-${card.gameId}`"
                    :value="card.faceIndex || 0"
                    @change="card.faceIndex = Number($event.target.value)"
                  >
                    <option v-for="(face, index) in card.faces" :key="face.name" :value="index">{{ face.name }}</option>
                  </select>
                  <label :for="`move-${card.gameId}`">Move to</label>
                  <select :id="`move-${card.gameId}`" :value="card.zone" @change="moveCard(card, $event.target.value)">
                    <option v-for="destination in zoneDefinitions" :key="destination.key" :value="destination.key">{{ destination.label }}</option>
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
            <p v-else class="opponent-zone-empty">Copy a card from your side to test this zone.</p>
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
              <button class="game-card-face" type="button" :aria-label="`Inspect ${displayedFace(card).name || card.name}`" @click="inspectCard(card)">
                <img v-if="displayedFace(card).imageUrl" class="game-card-image" :src="displayedFace(card).imageUrl" :alt="displayedFace(card).name || card.name" loading="lazy" />
                <span v-else class="game-card-placeholder" aria-hidden="true">✳</span>
                <span class="game-card-name">{{ displayedFace(card).name || card.name }}</span>
                <span v-if="card.counters.length" class="counter-chips">
                  <span v-for="counter in card.counters" :key="counter.name">{{ counter.name }} · {{ counter.count }}</span>
                </span>
              </button>
              <details class="game-card-tools">
                <summary aria-label="Card actions">•••</summary>
                <button class="tap-button" type="button" @click="card.tapped = !card.tapped">
                  {{ card.tapped ? "Untap" : "Tap" }}
                </button>
                <label v-if="card.faces?.length > 1" :for="`face-${card.gameId}`">Show face</label>
                <select
                  v-if="card.faces?.length > 1"
                  :id="`face-${card.gameId}`"
                  :value="card.faceIndex || 0"
                  @change="card.faceIndex = Number($event.target.value)"
                >
                  <option v-for="(face, index) in card.faces" :key="face.name" :value="index">{{ face.name }}</option>
                </select>
                <label :for="`move-${card.gameId}`">Move to</label>
                <select :id="`move-${card.gameId}`" :value="card.zone" @change="moveCard(card, $event.target.value)">
                  <option v-for="destination in zoneDefinitions" :key="destination.key" :value="destination.key">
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
                <button class="tap-button copy-opponent-button" type="button" @click="copyToOpponent(card)">
                  Copy to opponent battlefield
                </button>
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
            <img
              v-if="displayedFace(focusedCard).imageUrl"
              class="preview-card-image"
              :src="displayedFace(focusedCard).imageUrl"
              :alt="displayedFace(focusedCard).name || focusedCard.name"
            />
            <p v-else class="preview-empty">No image available.</p>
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
