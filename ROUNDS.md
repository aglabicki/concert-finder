# Rounds

Base: 6e08f234129a3061d36ba25b2854f9a882d184e4

## 1. Concert Watchlist

- **Spec:** docs/superpowers/specs/2026-11-29-concert-watchlist-design.md
- **Plan:** docs/superpowers/plans/2026-11-29-concert-watchlist.md
- **Commits:** 4443d6d..f160994

### What's new (my own words)

You can now keep a watchlist of concerts you're interested in or unsure about and ask the app to recheck them whenever you want. After a recheck, you see a report of what changed, such as new dates or prices, with the source and date for each change. If something couldn't be verified, the report says it's unknown instead of guessing. Past results are saved so you can look back at how a show changed over time. Prices are only compared when they're for the same kind of ticket, so you never see a misleading "cheaper" or "pricier" comparison.\

<!-- attested 2026-12-02 sha256:5990dc9d8841 -->

### Why next (my own words)

Finding concerts once is useful but people don't buy tickets the day they first see a show. They keep an eye on a few they're unsure about and wait for dates, prices, or availability to change. Without a watchlist, I'd have to remember to search again and work out for myself what was different. This feature makes the app useful over time by tracking shows for me, rechecking them, and reporting only verified changes. I also wanted it to be honest about what it doesn't know so I'm not misled by a bad price comparison or an unconfirmed update.

<!-- attested 2026-12-02 sha256:a4d361ad3a13 -->

## 2. Concert Outing Planner

- **Spec:** docs/superpowers/specs/2026-12-02-outing-planner-design.md
- **Plan:** docs/superpowers/plans/2026-12-02-outing-planner.md
- **Commits:** 145f93c..ee5a7ec

### What's new (my own words)

You can now pick a concert from your watchlist and get an outing plan for it. The app suggests when to leave, based on the show time, your travel time and an arrival buffer. It shows a cost breakdown where my estimates, like food and travel time, are labeled as estimates, and anything it doesn't know, like parking, transport, or lodging, is marked unknown instead of guessed. You can also export a calendar event with the venue and ticket link. If the watchlist says the show is cancelled or postponed the plan warns you.\

<!-- attested 2026-12-02 sha256:ec17f3bfdd74 -->

### Why next (my own words)

Round 1 helped me keep track of shows I was interested in but picking one still left a lot of work. I had to figure out when to leave and guess what the night would actually cost while remembering the venue and ticket link. This feature turns a choice from the watchlist into a plan I can act on. It suggests a departure time, breaks down the cost, and marks what's estimated or unknown instead of guessing. It also exports a calendar event and warns me if the show is cancelled or postponed, so I don't plan around a show that isn't happening.

<!-- attested 2026-12-02 sha256:4d82c081a7d1 -->
