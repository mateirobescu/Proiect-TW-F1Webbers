import { Badge } from '@/components/ui/badge';

/** Names of the statuses, for badges and the filter. */
export const STATUS_NAMES = { HELD: 'In checkout', CONFIRMED: 'Confirmed', EXPIRED: 'Timed out', CANCELLED: 'Cancelled' };

const VARIANTS = { HELD: 'outline', CONFIRMED: 'default', EXPIRED: 'secondary', CANCELLED: 'secondary' };

export default function ReservationStatus({ status }) {
  return <Badge variant={VARIANTS[status]}>{STATUS_NAMES[status]}</Badge>;
}
