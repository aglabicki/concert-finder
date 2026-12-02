# Rounds

Base: 6e08f234129a3061d36ba25b2854f9a882d184e4

## 1. Concert Watchlist

- **Spec:** docs/superpowers/specs/2026-11-29-concert-watchlist-design.md
- **Plan:** docs/superpowers/plans/2026-11-29-concert-watchlist.md
- **Commits:** 4443d6d..f160994

### What's new (my own words)

You can now keep a watchlist of concerts you're interested in or unsure about and ask the app to recheck them whenever you want. After a recheck, you see a report of what changed, such as new dates or prices, with the source and date for each change. If something couldn't be verified, the report says it's unknown instead of guessing. Past results are saved so you can look back at how a show changed over time. Prices are only compared when they're for the same kind of ticket, so you never see a misleading "cheaper" or "pricier" comparison.\

### Why next (my own words)

Finding concerts once is useful but people don't buy tickets the day they first see a show. They keep an eye on a few they're unsure about and wait for dates, prices, or availability to change. Without a watchlist, I'd have to remember to search again and work out for myself what was different. This feature makes the app useful over time by tracking shows for me, rechecking them, and reporting only verified changes. I also wanted it to be honest about what it doesn't know so I'm not misled by a bad price comparison or an unconfirmed update.
