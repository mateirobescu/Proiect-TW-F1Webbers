import { Link } from 'react-router';
import { Button } from '@/components/ui/button';

export default function NotFoundPage() {
  return (
    <section className="mx-auto w-full max-w-6xl px-5 py-20 sm:px-8">
      <h1 className="font-display text-4xl sm:text-5xl">This page does not exist</h1>
      <p className="mt-4 text-lg text-muted-foreground">The link may be old, or the address mistyped.</p>
      <Button asChild size="lg" className="mt-8">
        <Link to="/">Back to events</Link>
      </Button>
    </section>
  );
}
