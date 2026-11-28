import { Badge } from '@/components/ui/badge';

const STATUS = {
  DRAFT: ['Draft', 'outline'],
  PUBLISHED: ['Published', 'default'],
  CLOSED: ['Closed', 'secondary'],
  CANCELLED: ['Cancelled', 'destructive'],
};

export default function EventStatus({ status }) {
  const [label, variant] = STATUS[status];
  return <Badge variant={variant}>{label}</Badge>;
}
