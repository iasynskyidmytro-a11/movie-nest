'use client';

import * as React from 'react';
import type * as DialogPrimitive from '@radix-ui/react-dialog';

// Esc while a dialog and a toast are open together: it is for the dialog.
//
// Radix gives the key to the layer that was opened last and to no other. A toast
// that came after the dialog is that layer, and refusing the key there would only
// keep the toast: the dialog would never hear of it. So every open dialog says here
// how it takes Esc, and the toast hands the key over.

type EscapeHandler = (event: KeyboardEvent) => void;

// The upper dialog is the last. One that is closing stays until its animation has
// ended and takes the key for nothing, as in Radix: the second press of a quick
// double one must not close what is under it.
const openDialogs: EscapeHandler[] = [];

interface DialogEscapeTargetProps {
  /** The primitive that closes the dialog this stands in. */
  Close: typeof DialogPrimitive.Close;
  onEscapeKeyDown?: EscapeHandler;
}

/** Stands inside the content of a dialog, so it is there as long as the dialog is. */
export function DialogEscapeTarget({ Close, onEscapeKeyDown }: DialogEscapeTargetProps) {
  const closeRef = React.useRef<HTMLButtonElement>(null);

  // The same steps as in Radix. The page under the dialog reads `defaultPrevented`
  // to learn that the key is taken, also when the dialog refuses to close.
  const takeEscape = React.useEffectEvent((event: KeyboardEvent) => {
    onEscapeKeyDown?.(event);
    if (event.defaultPrevented) return;
    event.preventDefault();
    closeRef.current?.click();
  });

  React.useEffect(() => {
    const handler: EscapeHandler = (event) => takeEscape(event);
    openDialogs.push(handler);
    return () => {
      openDialogs.splice(openDialogs.indexOf(handler), 1);
    };
  }, []);

  // From inside its content a dialog is closed only by this button. The click is not
  // a person's: what the dialog was opened from must not react to it.
  return <Close ref={closeRef} hidden onClick={(event) => event.stopPropagation()} />;
}

// An open select, popover, menu or tooltip. A private attribute of Radix: it has no
// public way to ask whether another layer is open.
const INNER_LAYER = '[data-radix-popper-content-wrapper]';

interface ToastHandlers {
  onEscapeKeyDown?: EscapeHandler;
  onOpenChange?: (open: boolean) => void;
}

/**
 * How a toast takes Esc: the two handlers for the primitive. A toast can be kept open
 * only when the caller holds its `open`, as `Toaster` does.
 */
export function useToastEscape({ onEscapeKeyDown, onOpenChange }: ToastHandlers) {
  // Set once Esc was pressed over a dialog while this toast was shown. From then on
  // the toast waits for its time: a second press, meant for the dialog that has just
  // gone, would take the Undo away.
  const outlivesEscape = React.useRef(false);
  const staysOpen = React.useRef(false);

  React.useEffect(() => {
    // On the window, because Radix does not ask the toast when the dialog is above it.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && openDialogs.length > 0) outlivesEscape.current = true;
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, []);

  return {
    onEscapeKeyDown: (event: KeyboardEvent) => {
      onEscapeKeyDown?.(event);
      if (event.defaultPrevented) return;
      const upperDialog = openDialogs.at(-1);
      if (upperDialog) {
        // An inner layer cannot be closed from here, and the dialog under it must not
        // be: the toast closes, and the next press reaches that layer.
        if (!document.querySelector(INNER_LAYER)) upperDialog(event);
        return;
      }
      const isInToast = event.target instanceof Element && event.target.closest('[data-toast]') !== null;
      // Kept open below and not by `preventDefault`: the key is free for the page.
      staysOpen.current = outlivesEscape.current && !isInToast;
    },
    onOpenChange: (open: boolean) => {
      const isKept = !open && staysOpen.current;
      staysOpen.current = false;
      if (!isKept) onOpenChange?.(open);
    },
  };
}
