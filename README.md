# Vespa Ladder: live Match Control

Live courts, lines, leaderboard and Summit champions for the Vespa pickleball ladder. Part of Court Control (courtcontrolph.com). Runs on GitHub Pages with the same Supabase project as the other Court Control sites, in its own table `vespa_kv`.

## Pages
| Address | Who | What |
|---|---|---|
| `#/` Live | Players' phones | Courts, the 4 lines, "find your name", Summit streaks |
| `#/leaderboard` | Everyone | Wins, losses, best Summit streak |
| `#/champions` | Everyone | Champion photo wall (today only) |
| `#/tv` | TV / projector | Big-screen view, updates live |
| `#/control` Host | Officials (sign-in) | Check-in, record scores, fix results, players, photos, settings |

Add `?demo` to the address for practice mode, saved only in that browser.

## Event setup (Vespa, December 15, 2026, 8 AM to 1 PM)
- **Courts:** 6 courts. Court 10 is The Summit court. Courts 11 to 15 are flexible and take any level.
- **Levels:** 1 Challenger, 2 Contender, 3 Elite, 4 The Summit. Labels show the level number everywhere.
- **Games:** one game to 11, no deuce. Both scores are required. The winner must have 11 and the other team fewer.
- **Prizes:** 4 prizes. A player who wins 4 straight games on The Summit becomes a champion and is tagged resting until a host puts them back in line. Levels 1 to 3 play to 11; The Summit plays to 9.

## One-time setup
1. **Supabase:** open the shared project → SQL Editor → paste `setup.sql` → Run. It only creates the new `vespa_kv` table and its policies. Existing tables and past tournaments are not touched.
2. **Keys:** `config.js` already points at the shared project. Nothing to change unless the project changes.
3. **Sign-in:** the same official emails as the other Court Control sites can run this ladder.

## How it runs
- **Check-in:** type a name and press Enter. On **Auto**, the player goes to the level where he gets on court soonest. Pick a level to override it, from 1 to 3. The Summit is earned, never a starting level.
- **Courts:** when a court frees up, the 4 players who have waited longest are called. Court 10 serves The Summit first, and lower levels use it only when fewer than 4 players are waiting for The Summit.
- **Partners:** the 4 are split into two pairs that avoid repeat partners. Use **Partners** on the court card or **Fix teams** under Results if players paired up differently.
- **Results:** enter both scores and tap **Won** next to the winning team. Winners join the next level's line, losers the level below.
- **Mistakes:** under **Results**, use **Fix teams**, **Swap winner**, **Edit score** or **Void**. Standings recalculate immediately.
- **No-show:** on the court card, use **No-show? Replace…**. The next player at that level comes in and the no-show is set to resting.
- **Resting, leaving, level:** in **Players**, use **Rest** / **Back in line**, **Check out**, or **Set level** to override where a player will come in.
- **Settings:** streak target (5), number of prizes (4), each court's home level (including Flexible), auto-calling, and whether Summit games stay on Court 10.

## Files
`index.html`, `style.css`, `config.js`, `engine.js` (ladder rules), `app.js` (screens and saving), `logo.js`, `setup.sql`, `CNAME`.
