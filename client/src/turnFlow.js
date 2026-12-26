export function passTurnFlowPriority(flow, steps, stackHasCards) {
  if (!steps[flow.stepIndex]?.hasPriority) return flow;

  if (flow.priorityPlayerId === flow.activePlayerId) {
    const opponentId = flow.activePlayerId === "local" ? "opponent" : "local";
    return { ...flow, priorityPlayerId: opponentId };
  }

  if (stackHasCards || flow.stepIndex >= steps.length - 1) {
    return { ...flow, priorityPlayerId: flow.activePlayerId };
  }

  const stepIndex = flow.stepIndex + 1;
  return {
    ...flow,
    stepIndex,
    priorityPlayerId: steps[stepIndex].hasPriority ? flow.activePlayerId : null
  };
}
