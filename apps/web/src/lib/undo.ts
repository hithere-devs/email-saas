/** Changes that can still be taken back, newest last. */
let steps: { id: string; run: () => void }[] = [];

export function pushUndo(id: string, run: () => void) {
  dropUndo(id);
  steps.push({ id, run });
}

export function dropUndo(id: string) {
  steps = steps.filter((step) => step.id !== id);
}

export function undo() {
  steps.pop()?.run();
}
