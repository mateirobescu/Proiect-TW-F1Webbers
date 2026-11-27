import Ticket from '@/components/Ticket.jsx';

/**
 * Login and sign-up: the form, and on wide screens a ticket beside it.
 *
 * @param {object} props
 * @param {string} props.title
 * @param {import('react').ReactNode} props.children
 * @param {string} [props.holder] Name printed on the ticket.
 */
export default function AuthLayout({ title, children, holder }) {
  return (
    <div className="grid flex-1 lg:grid-cols-2">
      <section className="flex items-center justify-center px-5 py-10 sm:px-8">
        <div className="w-full max-w-md">
          <h1 className="mb-7 font-display text-3xl sm:text-4xl">{title}</h1>
          {children}
        </div>
      </section>

      <aside aria-hidden="true" className="hidden items-center justify-center overflow-hidden bg-panel p-12 lg:flex">
        <div className="w-full max-w-md -rotate-3">
          <Ticket
            stub={
              <dl className="flex w-full justify-between text-sm">
                {['Section', 'Row', 'Seat'].map((part) => (
                  <div key={part}>
                    <dt className="text-ticket-foreground/65">{part}</dt>
                    <dd className="mt-1 h-7 w-20 rounded bg-ticket-foreground/10" />
                  </div>
                ))}
              </dl>
            }
          >
            <p className="text-sm text-ticket-foreground/65">Ticket holder</p>
            <p className="mt-2 line-clamp-3 min-h-[2.5em] font-display text-4xl leading-tight break-words">
              {holder || <span className="text-ticket-foreground/30">Your name here</span>}
            </p>
          </Ticket>
        </div>
      </aside>
    </div>
  );
}
