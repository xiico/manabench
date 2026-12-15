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
  { key: "command", label: "Command zone" }
];

let nextCardId = 0;
const library = ref(
  props.deck.cards.flatMap((card) =>
    Array.from({ length: card.quantity }, () => ({
      ...card,
      gameId: `${card.scryfallId}-${nextCardId++}`,
      tapped: false,
      counters: [],
      counterDraft: "+1/+1"
    }))
  )
);
const cardsInZones = ref([]);
const life = ref(20);
const draggedCardId = ref(null);

const zones = computed(() => zoneDefinitions.map((zone) => ({
  ...zone,
  cards: cardsInZones.value.filter((card) => card.zone === zone.key)
})));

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
            <h2>Remote player area</h2>
          </div>
          <span class="waiting-badge"><span></span> Not connected</span>
        </div>
        <div class="opponent-zones" aria-hidden="true">
          <div>HAND <span>—</span></div>
          <div>BATTLEFIELD</div>
          <div>GRAVEYARD <span>—</span></div>
        </div>
        <p class="opponent-note">This space is reserved for an opponent in a future update.</p>
      </section>

      <section class="local-half" aria-label="Local player board">
        <header class="local-player-header">
          <div>
            <span class="player-kicker">YOUR SIDE</span>
            <h2>Local player</h2>
          </div>
          <div class="life-tracker" aria-label="Life total">
            <button type="button" aria-label="Lose one life" @click="life -= 1">−</button>
            <div><strong>{{ life }}</strong><span>LIFE</span></div>
            <button type="button" aria-label="Gain one life" @click="life += 1">+</button>
          </div>
        </header>

        <div class="zone-grid">
          <section
            v-for="zone in zones"
            :key="zone.key"
            class="game-zone"
            :class="[`zone-${zone.key}`, { 'zone-drag-over': draggedCardId }]"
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
              >
                <img v-if="card.imageUrl" class="game-card-image" :src="card.imageUrl" :alt="card.name" loading="lazy" />
                <div v-else class="game-card-placeholder" aria-hidden="true">✳</div>
                <div class="game-card-content">
                  <strong>{{ card.name }}</strong>
                  <div v-if="card.counters.length" class="counter-chips">
                    <span v-for="counter in card.counters" :key="counter.name">{{ counter.name }} · {{ counter.count }}</span>
                  </div>
                  <details class="game-card-tools">
                    <summary>Card actions</summary>
                    <button class="tap-button" type="button" @click="card.tapped = !card.tapped">
                      {{ card.tapped ? "Untap" : "Tap" }}
                    </button>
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
                    <div v-if="card.counters.length" class="counter-list">
                      <div v-for="counter in card.counters" :key="counter.name">
                        <span>{{ counter.name }}: {{ counter.count }}</span>
                        <button type="button" :aria-label="`Remove one ${counter.name} counter`" @click="changeCounter(card, counter, -1)">−</button>
                        <button type="button" :aria-label="`Add one ${counter.name} counter`" @click="changeCounter(card, counter, 1)">+</button>
                      </div>
                    </div>
                  </details>
                </div>
              </article>
            </div>
            <p v-else class="zone-empty">Drop a card here or move one from its actions.</p>
          </section>
        </div>
      </section>
    </main>
  </div>
</template>
