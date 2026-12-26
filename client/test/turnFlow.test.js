import assert from "node:assert/strict";
import test from "node:test";
import { passTurnFlowPriority } from "../src/turnFlow.js";

const steps = [
  { step: "Untap step", hasPriority: false },
  { step: "Upkeep", hasPriority: true },
  { step: "Draw step", hasPriority: true },
  { step: "Cleanup", hasPriority: false }
];

function upkeepFlow(activePlayerId = "local") {
  return {
    activePlayerId,
    priorityPlayerId: activePlayerId,
    turnNumber: 1,
    stepIndex: 1
  };
}

test("local priority passes advance the step after both players pass", () => {
  const firstPass = passTurnFlowPriority(upkeepFlow(), steps, false);
  assert.equal(firstPass.priorityPlayerId, "opponent");
  assert.equal(firstPass.stepIndex, 1);

  const secondPass = passTurnFlowPriority(firstPass, steps, false);
  assert.equal(secondPass.stepIndex, 2);
  assert.equal(secondPass.priorityPlayerId, "local");
});

test("local priority passes do not advance while cards remain on the stack", () => {
  const opponentHasPriority = passTurnFlowPriority(upkeepFlow(), steps, true);
  const afterOpponentPass = passTurnFlowPriority(opponentHasPriority, steps, true);

  assert.equal(afterOpponentPass.stepIndex, 1);
  assert.equal(afterOpponentPass.priorityPlayerId, "local");
});

test("the active player receives priority at the next step for either player", () => {
  const flow = upkeepFlow("opponent");
  const afterBothPass = passTurnFlowPriority(
    passTurnFlowPriority(flow, steps, false),
    steps,
    false
  );

  assert.equal(afterBothPass.stepIndex, 2);
  assert.equal(afterBothPass.priorityPlayerId, "opponent");
});
