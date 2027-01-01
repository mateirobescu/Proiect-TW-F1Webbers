# Demonstration

About ten minutes, on one computer. One command does the hard part: it makes a database with the demo data, starts the production build and shows what the packages CON and AUD promise.

```bash
npm run db:up
npm run demo
```

It waits for **Enter** before each part, so there is time to talk. Everything runs on `tickets_demo`, a database that is made again every time; your development data is not touched. `npm run demo -- --no-wait` runs the same without pauses in about 20 seconds and ends with exit code 1 if anything is not as it should be: a good last check on the day itself.

## Before

- Docker runs (`npm run db:up`), and port 3300 is free.
- Run `npm run demo -- --no-wait` once.
- Open two browser windows: a normal one for the buyer and a private one for the admin or organizer. They need separate logins.

The script prints the accounts and their password. They work only in this database.

## In the browser: what the application does

1. **Visitor.** Open the address that the script prints. 37 events are on sale; filter by name or date. *Open day for schools* is sold out.
2. **Buyer** (`attendee@example.com`). Open *Chamber orchestra*, pick seats, check out. The countdown runs. Pay, and the tickets appear with their QR codes; download the PDF.
   A checkout lasts only **45 seconds** here, so that part 2 below does not take long. If it runs out while you talk, that is the feature: pick again.
3. **Organizer** (`organizer@example.com`). Account menu → **Manage events** → **New event**, start from a template, publish. Then **Sales** of an event that is over, to see who came.
4. **Entrance.** **Sales** of *Chamber orchestra* → **Check tickets**: scan the buyer's QR code with the camera, or type its code. The first time it lets them in, the second time it does not.

## In the terminal: what the packages promise

| Part | What it shows | Promise |
| :-- | :-- | :-- |
| 1 | 25 people ask for 10 seats in the same moment: 10 × `201`, 15 × `409`, no seat given twice | CON, INV-1 |
| 2 | Nobody pays. After 45 seconds all seats are free again, and paying late is refused | CON, INV-3 |
| 3 | The whole story of one ticket, bought and given back, read from the audit log. Open the printed address as `admin@example.com` to see it as a page | AUD, FR-U5 |
| 4 | `UPDATE`, `DELETE` and `TRUNCATE` on the log are refused by the database | AUD, INV-5 |
| 5 | The log is replayed and agrees with the data. Then a role is changed directly in the database, and the check names the account | AUD |

During part 1, show the page of the event (the script prints its address): all ten seats are in checkout. During part 2, load it again.

At the end the application stays open until you press Enter, for questions.

## Questions that may come

- **Could the seats be given twice without your locks?** No: a unique index refuses it even then. [ADR 0001](adr/0001-con-seat-allocation.md) has the alternatives and their measurements.
- **Can you change the log as the owner of the database?** Yes. The check in part 5 notices it, unless somebody changes the log and the data so that they fit together. [ADR 0002](adr/0002-aud-audit-trail.md) says so.
- **How many users does it carry?** See [capacity.md](capacity.md).

## On the live site

The same demo data can be added to the server ([deployment.md](deployment.md), "First admin and demo data"), and the log checked there. Parts 1 to 4 run only on your own computer: the script refuses any other database.
