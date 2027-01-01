import { LoaderCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import { messageOf } from '@/api/client.js';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

/**
 * Asks first, then runs an API call. Closes when it succeeds; stays open with
 * the reason when it fails.
 *
 * @param {object} props
 * @param {boolean} props.open
 * @param {(open: boolean) => void} props.onOpenChange
 * @param {string} props.title
 * @param {string} props.description
 * @param {string} props.confirm Label of the button that does it.
 * @param {boolean} [props.destructive]
 * @param {() => Promise<void>} props.onConfirm
 * @param {import('react').ReactNode} [props.children] The trigger, if a button opens it.
 */
export default function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirm,
  destructive,
  onConfirm,
  children,
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const opener = useRef(null);

  async function run() {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setProblem('');
        onOpenChange(next);
      }}
    >
      {children}
      <AlertDialogContent
        onOpenAutoFocus={() => {
          opener.current = document.activeElement;
        }}
        onCloseAutoFocus={(event) => {
          if (children) return; // Radix returns the focus to the trigger itself.
          event.preventDefault();
          opener.current?.focus();
        }}
      >
        <AlertDialogTitle className="min-w-0 break-words">{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Go back</AlertDialogCancel>
          <Button variant={destructive ? 'destructive' : 'default'} aria-disabled={busy} onClick={run}>
            {busy && <LoaderCircle className="animate-spin" />}
            {confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A button that opens the dialog and then calls `onOpen`. Other props go to the dialog. */
export function ConfirmAction({ trigger, disabled, size, onOpen, ...dialog }) {
  const [open, setOpen] = useState(false);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpen?.();
        setOpen(next);
      }}
      {...dialog}
    >
      <AlertDialogTrigger asChild>
        <Button type="button" variant={dialog.destructive ? 'outline' : 'default'} size={size} disabled={disabled}>
          {trigger}
        </Button>
      </AlertDialogTrigger>
    </ConfirmDialog>
  );
}
