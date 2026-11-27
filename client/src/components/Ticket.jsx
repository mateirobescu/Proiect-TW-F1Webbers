/**
 * The ticket shape used wherever something is, or becomes, a ticket.
 *
 * @param {object} props
 * @param {import('react').ReactNode} props.children Main part.
 * @param {import('react').ReactNode} props.stub The part below the tear line.
 */
export default function Ticket({ children, stub }) {
  return (
    <div className="ticket-shape rounded-xl bg-ticket text-ticket-foreground [--tear:6.5rem]">
      <div className="p-7 pb-8">{children}</div>
      <div className="flex h-(--tear) items-center border-t-2 border-dashed border-ticket-foreground/25 px-7">{stub}</div>
    </div>
  );
}
