import { Badge } from '@/components/ui/badge';

/** Names of the statuses, for badges and the filter. */
export const STATUS_NAMES = { VALID: 'Valid', CANCELLED: 'Cancelled' };

/** @param {{ ticket: { status: string, checkedInAt: string | null } }} props */
export default function TicketStatus({ ticket: { status, checkedInAt } }) {
  // A used ticket stays VALID on the server, but it lets nobody in again.
  if (status === 'VALID' && checkedInAt) return <Badge variant="secondary">Used</Badge>;
  return <Badge variant={status === 'VALID' ? 'default' : 'secondary'}>{STATUS_NAMES[status]}</Badge>;
}
