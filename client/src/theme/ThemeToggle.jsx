import { Moon, Sun } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';

/** Switches between light and dark. Until used, the page follows the system (public/theme.js). */
export default function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));

  function toggle() {
    document.documentElement.classList.toggle('dark', !dark);
    try {
      localStorage.setItem('theme', dark ? 'light' : 'dark');
    } catch {
      // Storage is blocked: the choice lasts until the page is reloaded.
    }
    setDark(!dark);
  }

  return (
    <Button variant="ghost" size="icon" onClick={toggle} aria-label={dark ? 'Use light theme' : 'Use dark theme'}>
      {dark ? <Sun /> : <Moon />}
    </Button>
  );
}
