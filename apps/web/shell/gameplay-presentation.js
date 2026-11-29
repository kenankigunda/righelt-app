const recoveryBlocksTargets = game => Boolean(game?.recovering || game?.confirmationOverdue || game?.storageBlocked
  || game?.unsavedCommand || game?.upgradeRequired || game?.connectionFailed || game?.rulesChecking
  || game?.syncStatus === 'confirming');

export const boardGameplayActions = (game, { frozen = false } = {}) =>
  Array.isArray(game?.legalActions) && !game?.inHistoryMode && !recoveryBlocksTargets(game) && !frozen
    ? game.legalActions
    : [];
