# Press Play daily price drill

Training site for Press Play Cards: every day at 12:30 PM Eastern it shows 10 new cards each for Pokémon, Magic, One Piece, Riftbound, Lorcana and Yu-Gi-Oh. Look each card up on TCGplayer, enter the set, number and Near Mint Market Price, and check your answer. Each answer shows the 80% credit / 60% cash trade-in and a short lesson.

**Site:** https://sonkneeday.github.io/press-play-drill/

## How it works

- `scripts/build.mjs` pulls TCGplayer sets, cards and prices from [tcgcsv.com](https://tcgcsv.com) (free, updated daily), picks 10 English singles per game across four price bands (under $1, $1–20, $20–150, $150+) and across old and new sets, and writes `site/data/YYYY-MM-DD.json`.
- `.github/workflows/daily-drill.yml` runs that script every two hours, saves new drills here, and publishes `site/` to GitHub Pages.
- `site/index.html` is the whole drill page. It switches to the new day's cards at 12:30 PM New York time. Progress is saved in each person's own browser; "Copy my results" gives a summary trainees can text or email you.

## Why it runs every two hours

GitHub often starts scheduled runs many hours late (sometimes after midnight). So the workflow runs every two hours: each run builds today's cards if they're missing, and after 4 PM Eastern it also builds tomorrow's cards from that afternoon's TCGplayer prices. Even a very late run lands before the 12:30 PM switch. Runs with nothing new to build stop without republishing the site.

## Common tasks

- **Rebuild today's cards:** Actions tab → Daily drill → Run workflow → tick "Rebuild today's cards".
- **Change how many cards or the price bands:** edit `PER_GAME` and `TIERS` at the top of `scripts/build.mjs`.
- **Skip certain sets:** add words to the `skip` pattern for that game in `scripts/build.mjs`.
- **Test locally:** `node scripts/build.mjs`, then open `site/` with any static server (for example `npx serve site`).
