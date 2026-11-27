import { CircleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** Dashed box for "nothing here" and "could not load" (DESIGN.md, "Loading, empty and error"). */
export function Notice({ icon: Icon, title, children }) {
  return (
    <div className="flex items-start gap-4 rounded-lg border border-dashed border-input/60 p-6">
      <Icon className="mt-0.5 size-6 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div>
        <p className="font-semibold">{title}</p>
        <div className="mt-1 text-muted-foreground">{children}</div>
      </div>
    </div>
  );
}

export function LoadError({ title, children = 'Check your connection and try again.', onRetry }) {
  return (
    <div role="alert">
      <Notice icon={CircleAlert} title={title}>
        <p>{children}</p>
        <Button variant="outline" className="mt-4" onClick={onRetry}>
          Try again
        </Button>
      </Notice>
    </div>
  );
}
