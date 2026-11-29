/**
 * Stops a file dropped outside a drop target from replacing the app.
 *
 * Chromium's default for a file dropped on a page is to open it in that page.
 * In the desktop app (frameless, its own title bar) that swaps the entire UI
 * for an image/PDF/text view with no way to close it; in the browser it throws
 * the session away. Only the composer accepts files, so everywhere else is
 * declared "not a drop target": the cursor says so and the drop does nothing.
 *
 * Drops a component handles itself are left alone: its own `dragover` handler
 * runs first (React listens at the root, below `window`) and marks the event
 * handled.
 */

interface GuardedDragEvent {
  readonly defaultPrevented: boolean;
  readonly dataTransfer: { readonly types: readonly string[]; dropEffect: string } | null;
  preventDefault(): void;
}

type DragTarget = Pick<Window, "addEventListener" | "removeEventListener">;

const carriesFiles = (event: GuardedDragEvent): boolean => event.dataTransfer?.types.includes("Files") === true;

/** Installs the guard and returns a function that removes it. */
export function installFileDropGuard(target: DragTarget = window): () => void {
  const onDragOver = (event: GuardedDragEvent) => {
    if (!carriesFiles(event) || event.defaultPrevented) return;
    // Cancelling the event is what stops the default "open the file"; the
    // effect keeps the cursor honest about nothing happening here.
    event.preventDefault();
    event.dataTransfer!.dropEffect = "none";
  };
  const onDrop = (event: GuardedDragEvent) => {
    if (carriesFiles(event)) event.preventDefault();
  };
  target.addEventListener("dragover", onDragOver);
  target.addEventListener("drop", onDrop);
  return () => {
    target.removeEventListener("dragover", onDragOver);
    target.removeEventListener("drop", onDrop);
  };
}
