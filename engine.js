/* Vespa Ladder — ladder engine (pure logic, no DOM).
 * Stored state holds only players and games; everything else (levels, wins,
 * queues, streaks, champions) is derived, so editing a past result fixes
 * every number that depends on it. */
(function (root) {
  'use strict';

  var LEVELS = [{ n: 0, name: 'Flexible', label: 'Flexible court', cls: 'flex' },
    { n: 1, name: 'Challenger', label: 'Level 1 · Challenger', cls: 'l1' },
    { n: 2, name: 'Contender', label: 'Level 2 · Contender', cls: 'l2' },
    { n: 3, name: 'Elite', label: 'Level 3 · Elite', cls: 'l3' },
    { n: 4, name: 'The Summit', label: 'Level 4 · The Summit', cls: 'l4' }];

  function isoDate(t) {
    var d = new Date(t);
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
  }

  function defaultSettings() {
    return {
      streakTarget: 4,      // straight Summit wins for a prize
      maxWinners: 4,        // prizes available
      summitOnly: true,     // Summit games only on the Summit court
      autoFill: true,       // call the next group as soon as a court frees
      // Court 10 is the Summit court; Courts 11–15 are flexible (level 0 = any level)
      courts: [{ id: 10, level: 4 }, { id: 11, level: 0 }, { id: 12, level: 0 }, { id: 13, level: 0 }, { id: 14, level: 0 }, { id: 15, level: 0 }]
    };
  }

  function defaultState(now) {
    return { v: 1, seq: 0, session: { name: 'Vespa Ladder', date: '2026-12-15', time: '8:00 AM – 1:00 PM' },
      settings: defaultSettings(), players: [], games: [], off: [] };
  }

  function clamp(l) { return Math.max(1, Math.min(4, l)); }
  // Levels 1–3 play to 11; The Summit plays to 9. No deuce: the winner has exactly the target and the other team fewer.
  function targetFor(level) { return level === 4 ? 9 : 11; }
  function checkScores(winner, sa, sb, target) {
    if (sa === null || sb === null) throw new Error('Enter both scores');
    var ws = winner === 'A' ? sa : sb, ls = winner === 'A' ? sb : sa;
    if (ws !== target || ls >= target) throw new Error('Game is to ' + target + ': the winner must have ' + target + ' and the other team fewer');
  }
  function pairKey(a, b) { return a < b ? a + '|' + b : b + '|' + a; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function derive(state, now) {
    var S = state.settings, byId = {}, list = [];
    state.players.forEach(function (p) {
      var P = { id: p.id, name: p.name, start: p.start, joinedAt: p.joinedAt, readyAt: p.readyAt || 0,
        resting: !!p.resting, left: !!p.left, override: p.override || null, back: !!p.back,
        level: p.start, wins: 0, losses: 0, games: 0, streak: 0, best: 0, lastEnd: 0,
        status: 'queue', game: null, court: null, queuedAt: 0, champion: false, champRank: 0 };
      byId[p.id] = P; list.push(P);
    });
    var valid = state.games.filter(function (g) { return !g.void; });
    var active = valid.filter(function (g) { return !g.endedAt; }).sort(function (a, b) { return a.court - b.court; });
    var finished = valid.filter(function (g) { return g.endedAt; }).sort(function (a, b) { return a.endedAt - b.endedAt; });
    var partners = {};
    valid.forEach(function (g) {
      [g.a, g.b].forEach(function (t) { var k = pairKey(t[0], t[1]); partners[k] = (partners[k] || 0) + 1; });
    });
    var lastPartner = {};
    valid.slice().sort(function (a, b) { return a.startedAt - b.startedAt; }).forEach(function (g) {
      [g.a, g.b].forEach(function (t) { lastPartner[t[0]] = t[1]; lastPartner[t[1]] = t[0]; });
    });
    var champEvents = [];
    finished.forEach(function (g) {
      var win = g.winner === 'A' ? g.a : g.b;
      g.a.concat(g.b).forEach(function (pid) {
        var P = byId[pid]; if (!P) return;
        var won = win.indexOf(pid) >= 0;
        P.games++; if (won) P.wins++; else P.losses++;
        P.level = clamp(g.level + (won ? 1 : -1));
        P.lastEnd = g.endedAt;
        if (g.level === 4 && won) {
          P.streak++; if (P.streak > P.best) P.best = P.streak;
          if (P.streak === S.streakTarget) champEvents.push({ id: pid, at: g.endedAt, game: g.id });
        } else P.streak = 0;
      });
    });
    list.forEach(function (P) {
      if (P.override && P.override.at > P.lastEnd) {
        P.level = P.override.level;
        if (P.level !== 4) P.streak = 0;
      }
    });
    var seen = {}, champions = [];
    champEvents.sort(function (a, b) { return a.at - b.at; }).forEach(function (e) {
      if (seen[e.id] || champions.length >= S.maxWinners) return;
      seen[e.id] = 1; champions.push(e);
      byId[e.id].champion = true; byId[e.id].champRank = champions.length;
    });
    active.forEach(function (g) {
      g.a.concat(g.b).forEach(function (pid) {
        var P = byId[pid]; if (!P) return;
        P.status = 'playing'; P.game = g.id; P.court = g.court; P.level = g.level;
      });
    });
    var queues = { 1: [], 2: [], 3: [], 4: [] };
    list.forEach(function (P) {
      // New champions are tagged resting until a host puts them back in line
      if (P.champion && !P.back) P.resting = true;
      P.queuedAt = Math.max(P.joinedAt, P.readyAt, P.lastEnd);
      if (P.status === 'playing') return;
      if (P.left) P.status = 'left';
      else if (P.resting) P.status = 'resting';
      else { P.status = 'queue'; queues[P.level].push(P.id); }
    });
    [1, 2, 3, 4].forEach(function (L) {
      queues[L].sort(function (a, b) {
        var A = byId[a], B = byId[b];
        return (A.queuedAt - B.queuedAt) || (A.joinedAt - B.joinedAt) || (a < b ? -1 : 1);
      });
    });
    var off = state.off || [];
    var courts = S.courts.map(function (c) {
      var g = null;
      active.forEach(function (x) { if (x.court === c.id) g = x; });
      return { id: c.id, level: c.level, off: off.indexOf(c.id) >= 0, game: g };
    });
    return { players: byId, list: list, queues: queues, courts: courts, champions: champions,
      finished: finished, active: active, partners: partners, lastPartner: lastPartner, settings: S };
  }

  // Starting level for a new player: the level (1–3) where he gets on court soonest.
  // Key order: fewest full groups ahead; then a level where he completes a
  // foursome for a free court; then the level with the fewest players overall
  // (keeps Levels 1–3 balanced); then the lower level.
  function chooseLevel(d) {
    var freeCourt = d.courts.some(function (c) { return !c.off && !c.game; });
    var best = null;
    [1, 2, 3].forEach(function (L) {
      var q = d.queues[L].length;
      var pop = d.list.filter(function (P) { return P.level === L && P.status !== 'left'; }).length;
      var key = [Math.floor(q / 4), (freeCourt && q % 4 === 3) ? 0 : 1, pop, L];
      if (!best || less(key, best.key)) best = { L: L, key: key };
    });
    return best.L;
  }
  function less(a, b) {
    for (var i = 0; i < a.length; i++) { if (a[i] !== b[i]) return a[i] < b[i]; }
    return false;
  }

  // Split the four into two pairs, avoiding repeat partners.
  function pairUp(four, d) {
    var opts = [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]];
    var scored = opts.map(function (o) {
      var pairs = [[four[o[0][0]], four[o[0][1]]], [four[o[1][0]], four[o[1][1]]]];
      // Never the same partner as the player's previous game
      var bad = pairs.filter(function (p) { return d.lastPartner[p[0]] === p[1]; }).length;
      var c = (d.partners[pairKey(four[o[0][0]], four[o[0][1]])] || 0) + (d.partners[pairKey(four[o[1][0]], four[o[1][1]])] || 0);
      return { o: o, bad: bad, c: c, r: Math.random() };
    }).sort(function (a, b) { return (a.bad - b.bad) || (a.c - b.c) || (a.r - b.r); });
    var o = scored[0].o;
    return { a: [four[o[0][0]], four[o[0][1]]], b: [four[o[1][0]], four[o[1][1]]] };
  }

  function pickLevel(c, d, now) {
    var q = d.queues, S = d.settings;
    if (c.level === 4 && q[4].length >= 4) return 4;
    var best = 0, bestKey = null;
    [1, 2, 3, 4].forEach(function (L) {
      if (q[L].length < 4) return;
      if (L === 4 && S.summitOnly && c.level !== 4) return;
      var wait = now - d.players[q[L][0]].queuedAt;
      var key = [-wait, Math.abs(L - c.level)];
      if (!bestKey || key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) { best = L; bestKey = key; }
    });
    return best;
  }

  function fill(state, now) {
    var made = [];
    for (var guard = 0; guard < 40; guard++) {
      var d = derive(state, now);
      var free = d.courts.filter(function (c) { return !c.off && !c.game; })
        .sort(function (a, b) { return ((b.level === 4) - (a.level === 4)) || (a.id - b.id); });
      var done = false;
      for (var i = 0; i < free.length && !done; i++) {
        var c = free[i], L = pickLevel(c, d, now);
        if (!L) continue;
        var t = pairUp(d.queues[L].slice(0, 4), d);
        state.seq++;
        var g = { id: 'g' + state.seq, court: c.id, level: L, a: t.a, b: t.b, startedAt: now,
          endedAt: null, winner: null, sa: null, sb: null };
        state.games.push(g); made.push(g.id); done = true;
      }
      if (!done) break;
    }
    return made;
  }

  function findGame(state, id) {
    for (var i = 0; i < state.games.length; i++) if (state.games[i].id === id) return state.games[i];
    throw new Error('Game not found');
  }
  function findPlayer(state, id) {
    for (var i = 0; i < state.players.length; i++) if (state.players[i].id === id) return state.players[i];
    throw new Error('Player not found');
  }
  function isPlaying(state, id) {
    return state.games.some(function (g) { return !g.void && !g.endedAt && (g.a.indexOf(id) >= 0 || g.b.indexOf(id) >= 0); });
  }
  function score(v) {
    if (v === '' || v === null || v === undefined) return null;
    var n = parseInt(v, 10); return isNaN(n) ? null : Math.max(0, Math.min(99, n));
  }

  var actions = {
    addPlayer: function (s, a, now) {
      var name = String(a.name || '').replace(/\s+/g, ' ').trim();
      if (!name) throw new Error('Type a name first');
      var dup = s.players.some(function (p) { return !p.left && p.name.toLowerCase() === name.toLowerCase(); });
      if (dup && !a.allowDup) { var e = new Error(name + ' is already checked in'); e.code = 'dup'; throw e; }
      var L = a.level && a.level !== 'auto' ? clamp(parseInt(a.level, 10)) : chooseLevel(derive(s, now));
      if (L === 4) L = 3;
      s.seq++;
      var p = { id: 'p' + s.seq, name: name, start: L, joinedAt: now, readyAt: 0, resting: false, left: false, override: null };
      s.players.push(p);
      return { id: p.id, level: L };
    },
    finishGame: function (s, a, now) {
      var g = findGame(s, a.id);
      if (g.endedAt || g.void) throw new Error('That game is already finished');
      if (a.winner !== 'A' && a.winner !== 'B') throw new Error('Pick the winning team');
      var fsa = score(a.sa), fsb = score(a.sb);
      checkScores(a.winner, fsa, fsb, targetFor(g.level));
      g.winner = a.winner; g.sa = fsa; g.sb = fsb; g.endedAt = now;
      return { court: g.court };
    },
    editGame: function (s, a) {
      var g = findGame(s, a.id);
      if (!g.endedAt) throw new Error('Only finished games can be edited');
      if (a.winner === 'A' || a.winner === 'B') g.winner = a.winner;
      if ('sa' in a) g.sa = score(a.sa);
      if ('sb' in a) g.sb = score(a.sb);
      if (g.sa !== null && g.sb !== null) checkScores(g.winner, g.sa, g.sb, targetFor(g.level));
      g.edited = true;
      return {};
    },
    voidGame: function (s, a) { var g = findGame(s, a.id); g.void = true; return { court: g.court }; },
    restoreGame: function (s, a) { var g = findGame(s, a.id); g.void = false; return {}; },
    replacePlayer: function (s, a, now) {
      var g = findGame(s, a.gameId);
      if (g.endedAt || g.void) throw new Error('That game is not on court');
      var d = derive(s, now), next = d.queues[g.level][0];
      if (!next) throw new Error('Nobody is waiting at ' + LEVELS[g.level].name + ' to come in');
      [g.a, g.b].forEach(function (t) { var i = t.indexOf(a.pid); if (i >= 0) t[i] = next; });
      var p = findPlayer(s, a.pid); p.resting = true;
      return { inId: next };
    },
    // Host overrule: record the partners who actually played (and, for a finished game, who won).
    setTeams: function (s, a) {
      var g = findGame(s, a.id);
      if (g.void) throw new Error('That game was voided');
      var four = g.a.concat(g.b).slice().sort().join(',');
      var na = a.a || [], nb = a.b || [];
      if (na.length !== 2 || nb.length !== 2 || na.concat(nb).slice().sort().join(',') !== four) throw new Error('Pick the same four players');
      g.a = na.slice(); g.b = nb.slice();
      if (g.endedAt) {
        if (a.winner === 'A' || a.winner === 'B') g.winner = a.winner;
        if ('sa' in a) g.sa = score(a.sa);
        if ('sb' in a) g.sb = score(a.sb);
        g.edited = true;
      }
      return {};
    },
    setResting: function (s, a, now) {
      if (isPlaying(s, a.id)) throw new Error('Finish or replace his game first');
      var p = findPlayer(s, a.id); p.resting = !!a.resting; if (!a.resting) { p.readyAt = now; p.back = true; } return {};
    },
    setLeft: function (s, a, now) {
      if (isPlaying(s, a.id)) throw new Error('Finish or replace his game first');
      var p = findPlayer(s, a.id); p.left = !!a.left; if (!a.left) { p.readyAt = now; p.resting = false; } return {};
    },
    setLevel: function (s, a, now) {
      if (isPlaying(s, a.id)) throw new Error('Wait until his game ends');
      var p = findPlayer(s, a.id); p.override = { level: clamp(parseInt(a.level, 10)), at: now }; return {};
    },
    rename: function (s, a) {
      var name = String(a.name || '').replace(/\s+/g, ' ').trim();
      if (!name) throw new Error('Name cannot be empty');
      findPlayer(s, a.id).name = name; return {};
    },
    toggleCourt: function (s, a) {
      s.off = s.off || [];
      var i = s.off.indexOf(a.court);
      if (i >= 0) s.off.splice(i, 1); else s.off.push(a.court);
      return { off: i < 0 };
    },
    setCourtLevel: function (s, a) {
      s.settings.courts.forEach(function (c) { if (c.id === a.court) c.level = Math.max(0, Math.min(4, parseInt(a.level, 10) || 0)); });
      return {};
    },
    updateSettings: function (s, a) {
      var S = s.settings;
      if ('streakTarget' in a) S.streakTarget = Math.max(1, Math.min(20, parseInt(a.streakTarget, 10) || 5));
      if ('maxWinners' in a) S.maxWinners = Math.max(0, Math.min(50, parseInt(a.maxWinners, 10) || 0));
      if ('summitOnly' in a) S.summitOnly = !!a.summitOnly;
      if ('autoFill' in a) S.autoFill = !!a.autoFill;
      if ('name' in a) s.session.name = String(a.name).trim() || 'Vespa Ladder';
      if ('date' in a) s.session.date = a.date;
      if ('time' in a) s.session.time = String(a.time || '').trim();
      return {};
    },
    newSession: function (s, a, now) {
      s.players = []; s.games = []; s.off = []; s.seq = 0; s.session.date = isoDate(now);
      return {};
    },
    fill: function () { return {}; }
  };

  // Run one action on a copy of the state; then call the next groups if auto-fill is on.
  function run(state, name, args, now) {
    var s = clone(state);
    if (!actions[name]) throw new Error('Unknown action ' + name);
    var info = actions[name](s, args || {}, now) || {};
    if (s.settings.autoFill || name === 'fill') info.started = fill(s, now);
    else info.started = [];
    return { state: s, info: info };
  }

  var api = { LEVELS: LEVELS, defaultState: defaultState, derive: derive, run: run, fill: fill, targetFor: targetFor,
    chooseLevel: chooseLevel, isoDate: isoDate, clone: clone };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Ladder = api;
})(this);
