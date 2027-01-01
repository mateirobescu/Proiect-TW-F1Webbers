# Design guide

How the app looks and why. Read it before adding a screen. The values live in [`client/src/index.css`](client/src/index.css); if this page and that file disagree, the file is right and this page needs fixing.

## The idea

Two things people already know: **a paper ticket** and **a timing screen**.

- The ticket gives us the one decorative shape: a card with a tear line and two notches. Use it only for something that is, or is about to become, a ticket.
- The timing screen gives us the seat colours. On an F1 timing screen green, yellow and purple each have a meaning, and here they do too. Everything else stays neutral, so the seats are the most colourful thing on the page.

Keep one strong element per screen (the seat map, the ticket, the headline) and keep the rest quiet.

## Stack

| Part | Choice |
|---|---|
| Styling | Tailwind CSS 4 |
| Components | [shadcn/ui](https://ui.shadcn.com), plain JavaScript, copied into `client/src/components/ui/` |
| Behaviour and accessibility of menus, dialogs, etc. | Radix (comes with shadcn/ui) |
| Icons | `lucide-react` |
| Font | Archivo, served by us from `@fontsource-variable/archivo` |

The font is not loaded from Google: our Content-Security-Policy blocks other sites, and the course asks for the app to run locally.

## Colour

Always use the token name (`bg-primary`, `text-muted-foreground`), never a raw colour (`bg-green-700`). Tokens switch with the theme; raw colours do not.

| Token | Use |
|---|---|
| `background`, `foreground` | Page and its text |
| `card` | Header, menus, input fields |
| `muted-foreground` | Secondary text |
| `primary` | Racing green: the main action, links, focus ring |
| `secondary`, `accent` | Badges; hovered or focused menu items |
| `destructive` | Errors and actions that cannot be undone |
| `border` | Decorative lines |
| `input` | Outline of fields (darker than `border`, so fields can be found) |
| `panel`, `ticket` | Green panel and the paper ticket |

One `primary` button per section. A second action next to it is `outline`.

### Seat states

| State | Token | Colour | Shape |
|---|---|---|---|
| Free | `seat-free` | green | outline only |
| Your pick | `seat-selected` | purple | larger, filled, check mark |
| In someone's checkout | `seat-held` | amber | lower half filled |
| Taken | `seat-taken` | grey | filled, no outline |

- Colour never carries the state alone. The shape must still tell them apart in black and white.
- These four colours mean seats and nothing else. The one exception is the green dot for "Service running".
- Draw seats with [`Seat.jsx`](client/src/components/Seat.jsx) and put `SeatLegend` next to every map.

### Contrast

Text is at least 4.5:1 and field outlines, focus rings and seat colours at least 3:1, in both themes. `seat-taken` is lower on purpose (about 2:1): it cannot be used and should fade back. Check the ratio again when you change a token.

## Type

One family, two cuts.

| Role | Classes |
|---|---|
| Page headline | `font-display text-4xl sm:text-5xl xl:text-6xl` |
| Form or page title | `font-display text-3xl sm:text-4xl` |
| Section title | `font-display text-2xl sm:text-3xl` |
| Item title | `text-lg font-semibold` |
| Lead paragraph | `text-lg text-muted-foreground`, at most about 46 characters wide |
| Body | default size (16px) |
| Labels, help, errors, footer | `text-sm` |

- `font-display` is the wide, heavy cut. Use it for titles only.
- Nothing smaller than `text-sm`, except badges and initials.
- Numbers that change or line up (prices, countdown, seat numbers) get `tabular-nums`.
- Names can contain `ș` and `ț`. In large type over several lines use `leading-tight`, or the comma touches the next line.
- Sentence case everywhere. No all-caps labels.

## Layout

- Content width `max-w-6xl`, side padding `px-5 sm:px-8`. Section spacing `py-12`.
- Design for a 360px phone first, then add `sm:` (640), `md:` (768), `lg:` (1024). Nothing may scroll sideways at 320px.
- Corners: `rounded-md` for controls, `rounded-lg` for boxes, `rounded-xl` for the ticket.
- Separate sections with a line and space. Do not put every block in a card; boxes are for things that are really separate, such as one event in a list.
- Shadows only on things that float (menus, dialogs).

## Components

Use what exists before writing something new.

| Need | Use |
|---|---|
| Button, or a link that looks like one | `Button` (`asChild` around a `Link`) |
| Form field with label, hint and error | [`FormField.jsx`](client/src/components/FormField.jsx); `as={Textarea}` or `as={NativeSelect}` for other controls |
| Error for a whole form | `Alert variant="destructive"` |
| Menu | `DropdownMenu` |
| Confirming something serious: it cannot be undone, or it changes someone else's access | `ConfirmAction` (with its own button) or `ConfirmDialog` in [`ConfirmDialog.jsx`](client/src/components/ConfirmDialog.jsx) |
| Nothing here, or could not load | `Notice`, `LoadError` in [`Notice.jsx`](client/src/components/Notice.jsx) |
| Pages of a list | [`Pagination.jsx`](client/src/components/Pagination.jsx) |
| Seat map | [`SeatMap.jsx`](client/src/seatmap/SeatMap.jsx); a picture without `onToggle`, clickable with it |
| Role or status | `Badge` ([`ReservationStatus.jsx`](client/src/reservations/ReservationStatus.jsx) for reservations, [`TicketStatus.jsx`](client/src/tickets/TicketStatus.jsx) for tickets) |
| Time left to check out | [`useCountdown.js`](client/src/reservations/useCountdown.js), as `m:ss` in `role="timer"` |
| Sold, in checkout and free seats of a section | The bar in [`SalesPage.jsx`](client/src/organizer/SalesPage.jsx): dark for sold, amber for checkout, always with the numbers in words below |
| Yes or no at a glance, as at the entrance | The answer box in [`CheckInPage.jsx`](client/src/checkin/CheckInPage.jsx): full green or red, a sign, and the answer in words |
| Ticket | The shape: [`Ticket.jsx`](client/src/components/Ticket.jsx); a valid ticket with its code: [`IssuedTicket.jsx`](client/src/tickets/IssuedTicket.jsx); printed: [`pdf.js`](server/src/tickets/pdf.js), which repeats the light colours and the logo. QR codes are plain black on the paper colour, with nothing closer than 4 modules, or scanners fail |

Add another shadcn component from the `client/` folder:

```bash
npx shadcn@latest add dialog
```

Then check three things: it is `.jsx`, `npm run build` passes (the tool does not always install every package a component imports), and its sizes match ours. We changed the originals so they are easier to tap: buttons are 40px (`lg` 48px) and inputs 44px high.

Everything clickable shows the hand cursor, and disabled controls do not. A global rule in `index.css` does this, so do not add `cursor-pointer` by hand. Use a real `button` or link for anything clickable, never a `div` with `onClick`.

## Forms

- A visible label above every field. A placeholder is not a label.
- Words: people **pick seats** and **check out**; there is no cart. "Hold" and "held" are for code, API and docs only.
- Enter submits from any single-line field. Add `onKeyDown={submitOnEnter}` from [`submitOnEnter.js`](client/src/lib/submitOnEnter.js) to the form, because the browser's built-in behaviour can be cancelled by an extension, and give every other button inside a form `type="button"`.
- Validate on submit with the schema from `@f1/shared` and show every problem at once, each under its field.
- Focus goes to the first field with a problem. The message goes away once that field is changed.
- Problems that belong to no field ("Wrong e-mail or password") go in an `Alert` above the button.
- The first field has focus when the page opens, so typing and Enter work at once.
- While sending, set `aria-disabled` on the button, ignore further submits and show the spinner. Do not use `disabled`: the browser then drops the focus and Enter stops working. Keep what the user typed if it fails.
- Set `autoComplete` so password managers work.

## Loading, empty and error

Every view that loads data needs all three.

- **Empty** says what will appear here and, if the user can do something about it, offers the button.
- **Loading** says what is loading, with `role="status"`. Never leave the page empty.
- **Error** says what went wrong in plain words and offers a retry.
- Never show invented events, numbers or reviews to fill a page.

## Theme and motion

- Light and dark. The first visit follows the system; the header button overrides it and the choice is stored in `localStorage`.
- [`client/public/theme.js`](client/public/theme.js) sets the theme before the first paint. It is a separate file because our security policy blocks inline scripts.
- Motion only answers an action (a menu opening, a button being pressed). It is switched off for people who ask their system for reduced motion.

## Accessibility

- Everything works with the keyboard, with a visible focus ring.
- Icon-only buttons have an `aria-label`. Decorative pictures have `aria-hidden="true"`.
- One `h1` per page, and headings in order.

## Words

Short, plain sentences that speak to the user. Name the button after what it does ("Create account", not "Submit") and keep the same name everywhere. Errors say what to do next and do not apologise. The interface is in English.

## Before you call a screen done

1. Look at it at 320px, 360px and 1280px.
2. Look at it in light and dark.
3. Use it with the keyboard only.
4. See its loading, empty and error states.
