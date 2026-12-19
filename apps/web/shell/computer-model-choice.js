import {COMPUTER_MODEL_CHOICES,CURRENT_COMPUTER_MODEL} from '../generated/packages/shared-types/src/computer-play.js';

export const selectableComputerModel = id => id === CURRENT_COMPUTER_MODEL.id;
export const computerModelChoiceLabel = id => {
  const model = COMPUTER_MODEL_CHOICES.find(model=>model.id===id);
  return model && id!==CURRENT_COMPUTER_MODEL.id ? `${model.label} · Experimental` : null;
};
// Older dialog callers retain one current model without a comparison control.
export function renderComputerModelChoice() { return ''; }
