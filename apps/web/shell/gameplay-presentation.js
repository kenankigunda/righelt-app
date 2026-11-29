export const boardGameplayActions = (game, { frozen = false } = {}) =>
  Array.isArray(game?.legalActions) && !game?.inHistoryMode && !game?.gameplayMutationsBlocked && !frozen
    ? game.legalActions
    : [];
