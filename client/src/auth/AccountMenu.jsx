import { CalendarCog, LogOut, ReceiptText, ScrollText, Ticket, Users } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from './AuthProvider.jsx';

const firstLetter = (text) => [...text][0]?.toUpperCase() ?? '';

/** Header controls: log in and sign up for guests, the account menu for users. */
export default function AccountMenu() {
  const { user, registrationOpen, loading, logout } = useAuth();
  const [failed, setFailed] = useState(false);
  if (loading) return null;

  if (!user) {
    return (
      <>
        <Button asChild variant="ghost" className="px-2.5 sm:px-4">
          <Link to="/login">Log in</Link>
        </Button>
        {registrationOpen && (
          <Button asChild className="px-3 sm:px-4">
            <Link to="/register">Sign up</Link>
          </Button>
        )}
      </>
    );
  }

  function handleLogout(event) {
    event.preventDefault(); // keep the menu open, so a failure can be seen
    setFailed(false);
    logout().catch(() => setFailed(true));
  }

  const fullName = `${user.firstName} ${user.lastName}`;
  return (
    <DropdownMenu modal={false} onOpenChange={() => setFailed(false)}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="min-w-0 px-2" aria-label={`Account menu for ${fullName}`}>
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-bold text-primary-foreground">
            {firstLetter(user.firstName)}
            {firstLetter(user.lastName)}
          </span>
          <span className="hidden max-w-48 truncate sm:inline">{fullName}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>
          <span className="flex items-center justify-between gap-2">
            <span className="truncate">{fullName}</span>
            <Badge variant="secondary" className="capitalize">
              {user.role.toLowerCase()}
            </Badge>
          </span>
          <span className="block truncate font-normal text-muted-foreground">{user.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild className="py-2">
          <Link to="/tickets">
            <Ticket />
            Your tickets
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild className="py-2">
          <Link to="/reservations">
            <ReceiptText />
            Your reservations
          </Link>
        </DropdownMenuItem>
        {user.role !== 'ATTENDEE' && (
          <DropdownMenuItem asChild className="py-2">
            <Link to="/organizer/events">
              <CalendarCog />
              Manage events
            </Link>
          </DropdownMenuItem>
        )}
        {user.role === 'ADMIN' && (
          <DropdownMenuItem asChild className="py-2">
            <Link to="/admin/users">
              <Users />
              Manage accounts
            </Link>
          </DropdownMenuItem>
        )}
        {user.role === 'ADMIN' && (
          <DropdownMenuItem asChild className="py-2">
            <Link to="/admin/audit">
              <ScrollText />
              Audit log
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={handleLogout} className="py-2">
          <LogOut />
          Log out
        </DropdownMenuItem>
        {failed && (
          <p role="alert" className="px-2 py-1.5 text-sm text-destructive">
            Could not log you out. Please try again.
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
