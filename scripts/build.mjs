// Builds one day's price drill: 10 cards per game, pulled from TCGplayer data via tcgcsv.com.
// Run: node scripts/build.mjs            (builds today's drill, America/New_York date)
//      DRILL_DATE=2026-12-10 node scripts/build.mjs
//      FORCE=1 node scripts/build.mjs    (rebuild even if today's file exists)
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import path from "node:path";

const OUT = path.resolve("site/data");
const API = process.env.TCGCSV_API || "https://tcgcsv.com/tcgplayer";
const PER_GAME = 10;
const TIERS = [ // price bands and how many cards to take from each
  { name: "bulk", min: 0, max: 1, want: 2 },
  { name: "low", min: 1, max: 20, want: 3 },
  { name: "mid", min: 20, max: 150, want: 3 },
  { name: "high", min: 150, max: Infinity, want: 2 },
];

// Groups (sets) we skip: foreign-language, oversized, sealed-only, promos and other odd groups.
const SKIP_ALL = /token|art series|oversized|jumbo|japanese|chinese|korean|world championship|collectors?'? edition|international edition|bundle|judge|promo|blister|code card|playmat|sleeve|miscellaneous|prerelease|world'?s|deck exclusives|starter deck|trick or trade|mcdonald|\bleague\b|\bstaff\b|sample|\bdemo\b|box topper|\bgift\b/i;
const GAMES = [
  { key: "pokemon", label: "Pokémon", cat: 3,
    // 7 cards from 2020+ (Sword & Shield onward), 3 from older sets
    segments: [
      { from: "2020-01-01", tiers: [2, 2, 2, 1], sets: 9, buckets: 3 },
      { to: "2020-01-01", tiers: [0, 1, 1, 1], sets: 6, buckets: 3 },
    ],
    minPrice: 0.10, // the store doesn't buy Pokémon cards under 10 cents
    skip: /trainer kit|prize pack|pop series|black star|energies|first partner|futsal|collection|classic|battle academy/i },
  { key: "pokemonjp", label: "Pokémon JP", cat: 85, minPrice: 0.10,
    // same mix as English: 7 cards from Sword & Shield era onward (Japan: Nov 2019+), 3 older
    segments: [
      { from: "2019-11-01", tiers: [2, 2, 2, 1], sets: 9, buckets: 3 },
      { to: "2019-11-01", tiers: [0, 1, 1, 1], sets: 6, buckets: 3 },
    ],
    noGlobalSkip: true,
    skip: /energies|vending machine|unnumbered|promo|deck kit|half deck|constructed|starter|deck build box|premium trainer box|gift box|gift set|entry pack|quick construction|intro pack|battle strength|battle master|special deck|high-class deck|theme deck|battle deck|movie commemoration|theater|corocoro|contest|fan club|world hobby|mario|how i became|battle road|champion road|elementary|world champion|jumbo|family pokemon|master kit|gym challenge|special box|beginning set|start deck|battle academy|scramble/i },
  { key: "magic", label: "Magic", cat: 1,
    // half modern (2015+), half older
    segments: [
      { from: "2015-01-01", tiers: [1, 2, 1, 1], sets: 6, buckets: 3 },
      { to: "2015-01-01", tiers: [1, 1, 2, 1], sets: 6, buckets: 3 },
    ],
    skip: /secret lair|planechase|the list|mystery booster|playtest|unfinity|unstable|unhinged|unglued|heroes of the realm|celebration|duel deck|from the vault|summer magic|astral|arena|commander collection|signature spellbook|alchemy|ponies|universes within|game night|planechase anthology|archenemy|spellbook|masterpiece|alternate 4th/i },
  { key: "onepiece", label: "One Piece", cat: 68, skip: /tournament|event|pre-release|anniversary|premium/i },
  { key: "riftbound", label: "Riftbound", cat: 89, skip: /couture|champion/i },
  { key: "lorcana", label: "Lorcana", cat: 71, skip: /illumineer|challenge|d23|disney100|enchanted collection|gateway/i },
  { key: "yugioh", label: "Yu-Gi-Oh!", cat: 2,
    segments: [
      { from: "2015-01-01", tiers: [1, 2, 1, 1], sets: 6, buckets: 3 },
      { to: "2015-01-01", tiers: [1, 1, 2, 1], sets: 6, buckets: 3 },
    ],
    skip: /speed duel|duel terminal|tournament pack|\bots\b|sneak peek|prize|champion|special edition|\btins?\b|structure deck|starter|duelist league|game gift|advent calendar|mega pack|battle pack|duel devastator|\bdemo\b|rush duel/i },
];

// ---------- helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJSON(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": "press-play-drill (github.com/sonkneeday/press-play-drill)" } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      await sleep(120);
      return j.results ?? j;
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message}`);
      await sleep(1500 * i);
    }
  }
}
function hash(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { let a = seed; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const shuffle = (arr, rand) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const usd = (n) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ext = (p, key) => (p.extendedData || []).find((e) => e.name === key || e.displayName === key)?.value?.trim() || "";
const baseName = (n) => n.replace(/\s+-\s+[A-Z0-9]*\d+[A-Z]?\/\S+$/i, "").replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
const nyDate = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const exists = (f) => access(f).then(() => true, () => false);

function aliases(g) {
  const out = new Set([g.name]);
  for (const sep of [": ", " - "]) if (g.name.includes(sep)) out.add(g.name.split(sep).slice(1).join(sep));
  if (g.abbreviation) out.add(g.abbreviation);
  return [...out].filter(Boolean);
}

const RARITY = {
  magic: { C: "Common", U: "Uncommon", R: "Rare", M: "Mythic Rare", S: "Special", L: "Land", P: "Promo" },
  onepiece: { C: "Common", UC: "Uncommon", R: "Rare", SR: "Super Rare", SEC: "Secret Rare", L: "Leader", SP: "Special", P: "Promo", TR: "Treasure Rare" },
};
const rarityName = (g, r) => RARITY[g]?.[r] || r;

// ---------- lessons ----------
function lessons(game, card, siblings, otherPrintings) {
  const L = [];
  const m = card.number.match(/^(\d+)\/(\d+)$/);
  if (siblings.length > 1) {
    const s = [...siblings].sort((a, b) => a.market - b.market);
    const lo = s[0], hi = s[s.length - 1];
    if (hi.market >= lo.market * 2 && hi.market - lo.market >= 2) {
      L.push(`This set has ${siblings.length} versions of ${card.base}, from ${usd(lo.market)} (#${lo.number}) to ${usd(hi.market)} (#${hi.number}). The card number decides which one you're holding.`);
    }
  }
  if (m && +m[1] > +m[2]) L.push(`The number (${card.number}) is higher than the set size, so this is a secret rare. Slow down on these: they're usually the expensive versions.`);
  if (/1st edition/i.test(card.printing)) {
    L.push(game === "yugioh"
      ? `Priced as 1st Edition: check for "1st Edition" printed under the artwork on the left. Unlimited copies have nothing there and usually sell for less.`
      : `Priced as 1st Edition: check for the black 1st Edition stamp next to the bottom-left of the artwork before you quote this price.`);
  }
  if (otherPrintings.length) {
    L.push(`Same card, other printings: ${otherPrintings.map((o) => `${o.sub} ${usd(o.market)}`).join(", ")}. Set the Printing filter on TCGplayer to match what's in front of you.`);
  }
  if (card.low && card.low < card.market * 0.6 && card.market >= 3) {
    L.push(`The cheapest listing (${usd(card.low)}) is far below the market price. That's usually a damaged copy or a mislisting, so quote off Market Price for Near Mint.`);
  } else if (card.low && card.low > card.market * 1.5) {
    L.push(`The cheapest listing (${usd(card.low)}) is well above market, so few copies are for sale. Check recent sales before you make an offer.`);
  }
  if (card.market < 1) L.push(`Under $1. Before setting a card like this aside, check the number and look for stamps or special foil: a rarer version of the same card can be worth much more.`);
  else if (card.market >= 150) L.push(`At ${usd(card.market)}, look closely at condition (edges, corners, surface, centering) before trading. A played copy can be worth a lot less.`);
  if (!L.length) L.push(`${card.rarity || "This rarity"} from ${card.group}. Match the name, set symbol and number, then read Market Price for ${card.printing}.`);
  return L.slice(0, 3);
}

// ---------- picking ----------
// Loads the priced singles from a list of sets. Every answer uses TCGplayer's Market Price (marketPrice),
// never the lowest listing or the last sale.
async function loadPool(game, chosen, rand) {
  const minPrice = game.minPrice || 0;
  const pool = [];
  for (const g of chosen) {
    let products, prices;
    try {
      [products, prices] = [await getJSON(`${API}/${game.cat}/${g.groupId}/products`), await getJSON(`${API}/${game.cat}/${g.groupId}/prices`)];
    } catch (e) { console.warn(`  skip ${g.name}: ${e.message}`); continue; }
    const priceBy = new Map();
    for (const p of prices) if (p.marketPrice > 0 && p.marketPrice >= minPrice) (priceBy.get(p.productId) || priceBy.set(p.productId, []).get(p.productId)).push(p);
    const singles = products.filter((p) => ext(p, "Number") && !p.presaleInfo?.isPresale && priceBy.has(p.productId) && p.imageUrl && (p.imageCount ?? 1) > 0
      && !/^(T|Token)$/i.test(ext(p, "Rarity")) && !/\btoken\b|emblem|oversized|art card|checklist|double-sided/i.test(p.name));
    const sib = new Map();
    for (const p of singles) {
      const b = baseName(p.name).toLowerCase();
      const best = Math.max(...priceBy.get(p.productId).map((x) => x.marketPrice));
      (sib.get(b) || sib.set(b, []).get(b)).push({ number: ext(p, "Number"), market: best });
    }
    for (const p of singles) {
      const rows = priceBy.get(p.productId);
      const pick = rows[Math.floor(rand() * rows.length)];
      const card = {
        id: p.productId,
        name: p.name,
        base: baseName(p.name),
        group: g.name,
        groupId: g.groupId,
        groupAliases: aliases(g),
        released: g.publishedOn.slice(0, 10),
        number: ext(p, "Number"),
        rarity: rarityName(game.key, ext(p, "Rarity")),
        printing: pick.subTypeName,
        market: Math.round(pick.marketPrice * 100) / 100,
        low: pick.lowPrice ?? null,
        img: p.imageUrl.replace(/_\d+w\.jpg$/, "_in_1000x1000.jpg"),
        imgSmall: p.imageUrl.replace(/_\d+w\.jpg$/, "_400w.jpg"),
        url: p.url || `https://www.tcgplayer.com/product/${p.productId}`,
      };
      const others = rows.filter((r) => r !== pick).map((r) => ({ sub: r.subTypeName, market: r.marketPrice }));
      card.lessons = lessons(game.key, card, sib.get(card.base.toLowerCase()) || [], others);
      pool.push(card);
    }
  }
  return pool;
}

async function buildGame(game, date) {
  const rand = rng(hash(date + ":" + game.key));
  const now = Date.now();
  const groups = (await getJSON(`${API}/${game.cat}/groups`))
    .filter((g) => (game.noGlobalSkip || !SKIP_ALL.test(g.name)) && !game.skip.test(g.name) && Date.parse(g.publishedOn) < now - 3 * 864e5)
    .sort((a, b) => Date.parse(a.publishedOn) - Date.parse(b.publishedOn));
  if (!groups.length) throw new Error("no groups");
  // Era segments: each has a date range, how many sets to sample (spread over age buckets)
  // and how many cards to take from each price tier.
  const segments = game.segments || [{ tiers: TIERS.map((x) => x.want), sets: 12, buckets: 4 }];
  const picked = [], perGroup = {}, names = new Set(), allPool = [];
  const take = (c) => { picked.push(c); perGroup[c.group] = (perGroup[c.group] || 0) + 1; names.add(c.base.toLowerCase()); };
  const okay = (c, cap) => !picked.includes(c) && (perGroup[c.group] || 0) < cap && !names.has(c.base.toLowerCase());
  for (const seg of segments) {
    const segGroups = groups.filter((g) => (!seg.from || g.publishedOn >= seg.from) && (!seg.to || g.publishedOn < seg.to));
    if (!segGroups.length) continue;
    const nb = Math.min(seg.buckets, segGroups.length);
    const buckets = [...Array(nb).keys()].map((i) => segGroups.slice(Math.floor((i * segGroups.length) / nb), Math.floor(((i + 1) * segGroups.length) / nb)));
    const per = Math.ceil(seg.sets / nb);
    const chosen = buckets.flatMap((b) => shuffle(b, rand).slice(0, per));
    const pool = await loadPool(game, chosen, rand);
    allPool.push(...pool);
    const segPicked = [];
    TIERS.forEach((t, ti) => {
      const inTier = shuffle(pool.filter((c) => c.market >= t.min && c.market < t.max), rand);
      let n = 0;
      for (const c of inTier) { if (n >= seg.tiers[ti]) break; if (okay(c, 2)) { take(c); segPicked.push(c); n++; } }
    });
    // segment short on a tier: fill its quota from its own pool, most valuable first
    const want = seg.tiers.reduce((a, b) => a + b, 0);
    for (const cap of [2, 3]) for (const c of [...pool].sort((a, b) => b.market - a.market)) { if (segPicked.length >= want) break; if (okay(c, cap)) { take(c); segPicked.push(c); } }
  }
  const pool = allPool;
  // not enough in some tier: top up with the most valuable leftovers, then anything
  const rest = [...pool].sort((a, b) => b.market - a.market);
  for (const cap of [2, 3, 99]) for (const c of rest) { if (picked.length >= PER_GAME) break; if (okay(c, cap)) take(c); }
  if (picked.length < 5) throw new Error(`only ${picked.length} usable cards`);
  return { label: game.label, cards: shuffle(picked.slice(0, PER_GAME), rand) };
}

// ---------- set lists for the answer picker ----------
// Pokémon sets are grouped by series (name prefix first, then release date);
// One Piece by product line; every other game by release year. Newest first.
const POKEMON_ERAS = [
  ["Mega Evolution", /^ME\b|^ME\d|mega evolution/i, "2025-09-01"],
  ["Scarlet & Violet", /^SV\b|^SV\d|^SVE\b|scarlet (&|and) violet/i, "2023-03-01"],
  ["Sword & Shield", /^SWSH|sword (&|and) shield/i, "2020-02-01"],
  ["Sun & Moon", /^SM\b|^SM\d|sun (&|and) moon/i, "2017-02-01"],
  ["XY", /^XY\b/i, "2014-02-01"],
  ["Black & White", /^BW\b|black (&|and) white/i, "2011-04-01"],
  ["HeartGold & SoulSilver", /^HGSS|heartgold|call of legends/i, "2010-02-01"],
  ["Platinum", /^platinum|^arceus$|supreme victors|rising rivals/i, "2009-02-01"],
  ["Diamond & Pearl", /^DP\b|diamond (&|and) pearl/i, "2007-05-01"],
  ["EX", /^EX\b/i, "2003-06-01"],
  ["e-Card", /^expedition|^aquapolis|^skyridge/i, "2002-06-01"],
  ["Neo", /^neo\b|legendary collection|southern islands/i, "2000-12-01"],
  ["Original Series (Base to Gym)", /^base set|^jungle$|^fossil$|^team rocket$|^gym (heroes|challenge)/i, "0000"],
];
const POKEMON_JP_ERAS = [
  ["Mega Evolution", "2025-08-01"], ["Scarlet & Violet", "2023-01-20"], ["Sword & Shield", "2019-11-01"],
  ["Sun & Moon", "2016-11-01"], ["XY", "2013-08-01"], ["Black & White", "2010-12-01"],
  ["LEGEND (HeartGold & SoulSilver)", "2009-09-01"], ["Platinum", "2008-10-01"], ["Diamond & Pearl", "2006-10-01"],
  ["ADV & PCG (EX era)", "2003-01-01"], ["VS, Web & e-Card", "2001-07-01"], ["Neo", "1999-12-01"], ["Original Series", "0000"],
];
const POKEMON_OTHER = /promo|trainer kit|pop series|blister|miscellaneous|mcdonald|first partner|prize pack|league|professor program|kids wb|player placement|deck exclusives|battle academy|world championship|jumbo|trick or trade/i;
const ONEPIECE_LINES = ["Booster Packs (OP)", "Extra Boosters (EB)", "Premium Boosters (PRB)", "Starter Decks (ST)", "Promos & Other"];
const ERA_ORDER = { pokemon: [...POKEMON_ERAS.map((e) => e[0]), "Promos & Other"], pokemonjp: [...POKEMON_JP_ERAS.map((e) => e[0]), "Promos & Other"], onepiece: ONEPIECE_LINES };
function eraOf(gameKey, g) {
  const d = g.publishedOn.slice(0, 10);
  if (gameKey === "pokemon") {
    const byName = POKEMON_ERAS.find(([, re]) => re.test(g.name));
    if (byName) return byName[0];
    if (POKEMON_OTHER.test(g.name)) return "Promos & Other";
    if (Date.now() - Date.parse(g.publishedOn) < 3 * 864e5) return "Promos & Other"; // undated groups show up as "today"
    return (POKEMON_ERAS.find(([, , from]) => d >= from) || POKEMON_ERAS.at(-1))[0];
  }
  if (gameKey === "pokemonjp") {
    if (Date.now() - Date.parse(g.publishedOn) < 3 * 864e5) return "Promos & Other"; // undated groups show up as "today"
    if (/vending machine|corocoro|fan club|contest|world hobby|movie commemoration|theater limited|mcdonald/i.test(g.name)) return "Promos & Other";
    return POKEMON_JP_ERAS.find(([, from]) => d >= from)[0];
  }
  if (gameKey === "onepiece") {
    if (/release event|pre-release|promotion|demo deck|revision pack|collection sets/i.test(g.name)) return "Promos & Other";
    if (/^OP\d/i.test(g.name)) return "Booster Packs (OP)";
    if (/^EB\d/i.test(g.name)) return "Extra Boosters (EB)";
    if (/^PRB/i.test(g.name)) return "Premium Boosters (PRB)";
    if (/^(ST|SD|LT)-?\d/i.test(g.name)) return "Starter Decks (ST)";
    return "Promos & Other";
  }
  return d.slice(0, 4);
}
async function writeSetLists() {
  const out = { games: {} };
  const now = Date.now();
  for (const game of GAMES) {
    try {
      const groups = (await getJSON(`${API}/${game.cat}/groups`))
        .filter((g) => Date.parse(g.publishedOn) < now && (game.key === "pokemonjp" || !/japanese|chinese|korean/i.test(g.name)))
        .sort((a, b) => b.publishedOn.localeCompare(a.publishedOn) || a.name.localeCompare(b.name));
      const eras = [];
      for (const g of groups) {
        const name = eraOf(game.key, g);
        let e = eras.find((x) => x.name === name);
        if (!e) eras.push((e = { name, sets: [] }));
        e.sets.push({ id: g.groupId, name: g.name, abbr: g.abbreviation || "", date: g.publishedOn.slice(0, 10) });
      }
      const order = ERA_ORDER[game.key];
      if (order) eras.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
      out.games[game.key] = eras;
      console.log(`Set list ${game.label}: ${groups.length} sets in ${eras.length} groups`);
    } catch (e) { console.error(`  set list FAILED ${game.label}: ${e.message}`); }
  }
  if (Object.keys(out.games).length) await writeFile(path.join(OUT, "sets.json"), JSON.stringify(out));
}

// ---------- main ----------
// Which days to build: today (New York date) if it's missing, and after 4 PM Eastern also
// tomorrow, using the prices TCGplayer published that afternoon. GitHub often starts scheduled
// runs hours late, so building tomorrow's drill the evening before means a late run still lands
// before the 12:30 PM switch. DRILL_DATE=YYYY-MM-DD builds just that day.
function nyParts(d = new Date()) {
  return Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
}
function addDays(ymd, n) { const t = new Date(ymd + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
const ny = nyParts();
const today = `${ny.year}-${ny.month}-${ny.day}`;
const targets = process.env.DRILL_DATE ? [process.env.DRILL_DATE] : (+ny.hour >= 16 ? [today, addDays(today, 1)] : [today]);
// ONLY=pokemonjp,magic adds or rebuilds just those games in an existing day, leaving the rest as they are.
const ONLY = (process.env.ONLY || "").split(",").map((s) => s.trim()).filter(Boolean);

await mkdir(OUT, { recursive: true });
await writeSetLists();
let pricesAsOf = null;
try { const r = await fetch("https://tcgcsv.com/last-updated.txt"); if (r.ok) pricesAsOf = (await r.text()).trim(); } catch {}

let built = 0;
for (const date of targets) {
  const file = path.join(OUT, `${date}.json`);
  let existing = null;
  if (await exists(file)) {
    if (ONLY.length) existing = JSON.parse(await readFile(file, "utf8"));
    else if (!process.env.FORCE) { console.log(`${date} already built; skipping.`); continue; }
  }
  let index = { dates: [] };
  try { index = JSON.parse(await readFile(path.join(OUT, "index.json"), "utf8")); } catch {}
  const prevDate = [...index.dates].filter((d) => d < date).sort().pop();
  let prev = null;
  if (prevDate) try { prev = JSON.parse(await readFile(path.join(OUT, `${prevDate}.json`), "utf8")); } catch {}

  console.log(`=== Building drill for ${date} ===`);
  const out = existing ? { ...existing, games: { ...existing.games } } : { date, generatedAt: new Date().toISOString(), pricesAsOf, games: {} };
  let failures = 0;
  for (const g of GAMES) {
    if (existing && !ONLY.includes(g.key) && out.games[g.key]) continue;
    console.log(`Building ${g.label}...`);
    try {
      out.games[g.key] = await buildGame(g, date);
      console.log(`  ${out.games[g.key].cards.length} cards: ` + out.games[g.key].cards.map((c) => `${c.base} ${usd(c.market)}`).join(" | "));
    } catch (e) {
      failures++;
      console.error(`  FAILED ${g.label}: ${e.message}`);
      if (prev?.games?.[g.key]) out.games[g.key] = { ...prev.games[g.key], reused: prevDate };
      else out.games[g.key] = { label: g.label, cards: [], error: "No cards today. Check back tomorrow." };
    }
  }
  if (!existing && failures === GAMES.length) { console.error(`Every game failed for ${date}; not writing it.`); process.exitCode = 1; continue; }
  await writeFile(file, JSON.stringify(out, null, 1));
  index.dates = [...new Set([...index.dates, date])].sort();
  await writeFile(path.join(OUT, "index.json"), JSON.stringify(index));
  console.log(`Wrote ${file}`);
  built++;
}
if (!built) console.log("Nothing new to build.");
