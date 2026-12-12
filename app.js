/* Vespa Ladder — screens, saving and live updates. */
(function () {
  'use strict';
  var L = window.Ladder, LV = L.LEVELS;
  var CFG = window.LADDER_CONFIG || {};
  var params = new URLSearchParams(location.search);
  var NO_KEYS = !CFG.supabaseUrl || !CFG.supabaseAnonKey;
  var DEMO = params.has('demo') || NO_KEYS || !window.supabase;
  var sb = DEMO ? null : window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);
  var KEY = 'vespa-ladder-demo', PKEY = 'vespa-ladder-demo-photos';
  var LONG_WAIT = 20; // minutes before a wait shows in red

  var store = { state: null, rev: -1, photos: {}, user: null, official: null, loaded: false, error: null };
  var ui = { find: '', psearch: '', tab: 'courts', allResults: false };

  /* ---------- helpers ---------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function mins(t, now) { return Math.max(0, Math.floor((now - t) / 60000)); }
  function clock(t) { return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  function chip(l) { return '<span class="chip ' + LV[l].cls + '">' + LV[l].label + '</span>'; }
  function nm(d, id) { var p = d.players[id]; return esc(p ? p.name : '?'); }
  function team(d, ids) { return nm(d, ids[0]) + ' &amp; ' + nm(d, ids[1]); }
  function initials(n) { return String(n).split(' ').filter(Boolean).slice(0, 2).map(function (w) { return w[0].toUpperCase(); }).join(''); }
  function prettyDate(s) {
    try { return new Date(s + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }); } catch (e) { return s; }
  }
  function canEdit() { return DEMO || !!store.user; }
  function D() { return L.derive(store.state, Date.now()); }
  function friendly(err) {
    var m = (err && err.message) || String(err);
    if (/row-level security|permission denied|violates/i.test(m)) return 'This account is not on the officials list, so it cannot make changes.';
    if (/Failed to fetch|NetworkError/i.test(m)) return 'No internet connection. Try again.';
    return m;
  }

  var toastTimer;
  function toast(msg, err) {
    var t = document.getElementById('toast');
    t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.className = err ? 'err' : ''; }, err ? 5000 : 3500);
  }

  /* ---------- data ---------- */
  function readDemo() {
    try { store.state = JSON.parse(localStorage.getItem(KEY)); } catch (e) { store.state = null; }
    if (!store.state) store.state = L.defaultState(Date.now());
    try { store.photos = JSON.parse(localStorage.getItem(PKEY)) || {}; } catch (e) { store.photos = {}; }
  }
  function load() {
    if (DEMO) { readDemo(); store.loaded = true; return Promise.resolve(true); }
    return sb.from('vespa_kv').select('value,rev').eq('key', 'state').maybeSingle().then(function (r) {
      if (r.error) { store.error = friendly(r.error); if (!store.state) store.state = L.defaultState(Date.now()); store.loaded = true; return true; }
      var changedRev = !r.data || r.data.rev !== store.rev;
      if (r.data) { store.state = r.data.value; store.rev = r.data.rev; }
      else { store.state = store.state && store.rev < 0 ? store.state : L.defaultState(Date.now()); store.rev = -1; }
      store.error = null; store.loaded = true;
      return changedRev;
    });
  }
  function loadPhotos() {
    if (DEMO) return Promise.resolve();
    return sb.from('vespa_kv').select('key,value').like('key', 'photo:%').then(function (r) {
      var m = {}; (r.data || []).forEach(function (row) { m[row.key.slice(6)] = row.value && row.value.data; });
      store.photos = m;
    });
  }

  // Apply an action and save it. If another helper saved first, reload and redo it.
  function act(name, args) {
    var attempt = 0;
    function tryOnce() {
      var res = L.run(store.state, name, args, Date.now());
      if (DEMO) {
        store.state = res.state; localStorage.setItem(KEY, JSON.stringify(res.state)); changed();
        return Promise.resolve(res.info);
      }
      var p;
      if (store.rev < 0) {
        p = sb.from('vespa_kv').insert({ key: 'state', value: res.state, rev: 1 }).then(function (r) {
          if (r.error && !/duplicate/i.test(r.error.message)) throw new Error(friendly(r.error));
          return !r.error ? 1 : 0;
        });
      } else {
        var next = store.rev + 1;
        p = sb.from('vespa_kv').update({ value: res.state, rev: next, updated_at: new Date().toISOString() })
          .eq('key', 'state').eq('rev', store.rev).select('rev').then(function (r) {
            if (r.error) throw new Error(friendly(r.error));
            return r.data && r.data.length ? next : 0;
          });
      }
      return p.then(function (newRev) {
        if (newRev) { store.state = res.state; store.rev = newRev; changed(); return res.info; }
        if (++attempt > 3) throw new Error('Could not save. Check your connection and try again.');
        return load().then(tryOnce);
      });
    }
    try { return tryOnce(); } catch (e) { return Promise.reject(e); }
  }
  function run(name, args, ok) {
    return act(name, args).then(function (info) {
      if (ok) toast(typeof ok === 'function' ? ok(info) : ok);
      return info;
    }, function (e) { toast(friendly(e), true); return null; });
  }

  function resizeImage(file, max) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onerror = function () { reject(new Error('Could not read that photo')); };
      fr.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('That file is not a photo this browser can open')); };
        img.onload = function () {
          var s = Math.min(1, max / Math.max(img.width, img.height));
          var c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', 0.82));
        };
        img.src = fr.result;
      };
      fr.readAsDataURL(file);
    });
  }
  function savePhoto(pid, file) {
    return resizeImage(file, 900).then(function (data) {
      if (DEMO) {
        store.photos[pid] = data;
        try { localStorage.setItem(PKEY, JSON.stringify(store.photos)); } catch (e) { delete store.photos[pid]; throw new Error('Practice mode is out of space for photos'); }
        changed(); return;
      }
      return sb.from('vespa_kv').upsert({ key: 'photo:' + pid, value: { data: data, at: Date.now() }, rev: 0 }).then(function (r) {
        if (r.error) throw new Error(friendly(r.error));
        store.photos[pid] = data; changed();
      });
    });
  }
  function deletePhoto(pid) {
    if (DEMO) { delete store.photos[pid]; localStorage.setItem(PKEY, JSON.stringify(store.photos)); changed(); return Promise.resolve(); }
    return sb.from('vespa_kv').delete().eq('key', 'photo:' + pid).then(function (r) {
      if (r.error) throw new Error(friendly(r.error));
      delete store.photos[pid]; changed();
    });
  }
  function clearPhotos() {
    if (DEMO) { store.photos = {}; localStorage.removeItem(PKEY); return Promise.resolve(); }
    return sb.from('vespa_kv').delete().like('key', 'photo:%').then(function () { store.photos = {}; });
  }

  /* ---------- champions celebration ---------- */
  var seenChamps = null;
  function checkChampions(d) {
    var ids = d.champions.map(function (c) { return c.id; });
    if (seenChamps) ids.forEach(function (id) { if (seenChamps.indexOf(id) < 0) celebrate(d, id); });
    seenChamps = ids;
  }
  function celebrate(d, id) {
    var p = d.players[id]; if (!p) return;
    var el = document.getElementById('celebrate');
    var colors = ['#F5B700', '#E0338C', '#FFFFFF', '#8E3FD1', '#D6248F'];
    var conf = '';
    for (var i = 0; i < 70; i++) {
      conf += '<span class="conf" style="left:' + (Math.random() * 100).toFixed(1) + '%;background:' + colors[i % 5] +
        ';animation-duration:' + (2.5 + Math.random() * 3).toFixed(2) + 's;animation-delay:' + (Math.random() * 1.5).toFixed(2) + 's"></span>';
    }
    var photo = store.photos[id] ? '<div class="ph"><img src="' + store.photos[id] + '" alt=""></div>' : '';
    el.innerHTML = conf + '<div class="cel-box">' + window.LOGO_ICON + '<div class="kick">SUMMIT CHAMPION #' + p.champRank + '</div><div class="nm">' + esc(p.name) +
      '</div><div>' + d.settings.streakTarget + ' straight wins on The Summit!</div>' + photo + '<p class="small" style="opacity:.7;margin-top:18px">Tap to close</p></div>';
    el.hidden = false;
    clearTimeout(celebrate.t); celebrate.t = setTimeout(function () { el.hidden = true; }, 12000);
  }
  document.getElementById('celebrate').addEventListener('click', function () { this.hidden = true; });

  /* ---------- rendering ---------- */
  var app = document.getElementById('app');
  function route() { return (location.hash.replace(/^#\/?/, '').split('?')[0] || 'board'); }

  function keepRender(el, html) {
    var kept = {}, active = document.activeElement;
    el.querySelectorAll('[data-keep]').forEach(function (inp) {
      kept[inp.getAttribute('data-keep')] = { v: inp.value, f: inp === active, s: inp.selectionStart, e: inp.selectionEnd };
    });
    el.innerHTML = html;
    Object.keys(kept).forEach(function (k) {
      var inp = el.querySelector('[data-keep="' + k + '"]'); if (!inp) return;
      inp.value = kept[k].v;
      if (kept[k].f) { inp.focus(); try { inp.setSelectionRange(kept[k].s, kept[k].e); } catch (e) { /* number inputs */ } }
    });
  }

  function shell() {
    var r = route();
    document.body.classList.toggle('tv', r === 'tv');
    var nav = [['board', 'Live'], ['leaderboard', 'Leaderboard'], ['champions', 'Champions'], ['rules', 'Rules'], ['tv', 'TV'], ['control', 'Host']];
    var s = store.state ? store.state.session : { name: 'Vespa Ladder', date: '2026-12-15', time: '8:00 AM – 1:00 PM' };
    var banner = '';
    if (DEMO) banner = '<div class="mode">Practice mode: changes stay in this browser only' + (NO_KEYS ? ' (add your Supabase keys in config.js to go live)' : '') + '</div>';
    app.innerHTML = '<header class="top"><div class="top-in"><a class="brand" href="#/" aria-label="Vespa Ladder home">' + window.LOGO_FULL + '<span class="brand-txt">Vespa Ladder</span>' +
      '</a><div class="session">' + esc(prettyDate(s.date)) + (s.time ? '<br>' + esc(s.time) : '') + '</div><nav class="nav" aria-label="Main">' +
      nav.map(function (n) { return '<a href="#/' + n[0] + '"' + (r === n[0] ? ' class="on" aria-current="page"' : '') + '>' + n[1] + '</a>'; }).join('') +
      '</nav></div></header>' + banner + '<div id="err"></div><main id="view"></main>' +
      '<footer class="foot"><div>Vespa Ladder · match control by Court Control.<br>Levels 1 to 3 play to 11; The Summit plays to 9. No deuce. Every score is recorded. Winners move up, losers move down, partners shuffle.</div></footer>';
    renderView(true);
  }

  function renderView(fresh) {
    var el = document.getElementById('view'); if (!el) return;
    document.getElementById('err').innerHTML = store.error ? '<div class="mode" style="background:#F3E6FA;color:#2A0F3F">Could not reach the server: ' + esc(store.error) + '</div>' : '';
    if (!store.loaded) { el.innerHTML = '<p class="muted">Loading…</p>'; return; }
    var r = route(), d = D(), now = Date.now();
    if (r === 'control') return renderControl(el, d, now, fresh);
    var html = r === 'leaderboard' ? viewLeaderboard(d) : r === 'champions' ? viewChampions(d, true) : r === 'rules' ? viewRules() : r === 'tv' ? viewTV(d, now) : viewBoard(d, now);
    keepRender(el, html);
  }

  function viewRules() {
    var items = [
      ['Come on time', 'Check-in opens at <b>8:00 AM</b>. Be at the courts on time so your group is not held up.'],
      ['Your starting level', 'The system places you at the level the queue calls for. You may start on <b>Levels 1 to 3</b>. <b>Nobody starts on The Summit</b>; you must earn it.'],
      ['Scores', 'Levels 1 to 3 play <b>to 11</b>. The Summit plays <b>to 9</b>. No deuce. The winner must have the target score and the other team fewer. Both scores are required and every result is recorded.'],
      ['Moving up and down', 'Winners move <b>up one level</b>. Losers move <b>down one level</b>. The Summit stays on The Summit for winners and drops to Level 3 for losers. Level 1 losers stay on Level 1.'],
      ['Partners', 'Play with the partner the system assigns. You may <b>not</b> be paired with the same player in consecutive games. Only a host may change partners, and only to match the pair that actually played.'],
      ['Champions', 'Win <b>4 games in a row on The Summit</b> to become a Summit champion. There are 4 champion places. Once you are a champion, you are <b>taken out of the queue</b> to give others a chance. A host puts you back in line when the Summit queue is short.'],
      ['Find your name', 'Check in with your name at the desk. If you are not on the list, ask a host to add you.']
    ];
    return '<div class="section card"><div class="sec-head"><h2>Vespa Ladder rules</h2><span class="sub">Please read before you play</span></div>' +
      '<ol class="rules-list">' + items.map(function (x) { return '<li><b>' + x[0] + '.</b> ' + x[1] + '</li>'; }).join('') + '</ol></div>';
  }

  function changed() {
    if (!store.loaded) return;
    checkChampions(D());
    renderView(false);
  }

  /* ---------- shared pieces ---------- */
  function courtCard(c, d, now, hlIds) {
    var g = c.game, cls = g ? LV[g.level].cls : '';
    var head = '<div class="court-head"><div class="court-no"><small>COURT</small>' + c.id + '</div>' + (g ? chip(g.level) : '<span class="chip ghost">' + LV[c.level].label + '</span>') +
      (g ? '<span class="time">' + mins(g.startedAt, now) + ' min</span>' : '') + '</div>';
    var body;
    if (c.off) body = '<div class="idle">Court closed</div>';
    else if (!g) body = '<div class="idle">Waiting for 4 players</div>';
    else {
      var hA = hlIds && g.a.some(function (i) { return hlIds.indexOf(i) >= 0; });
      var hB = hlIds && g.b.some(function (i) { return hlIds.indexOf(i) >= 0; });
      body = '<div class="teams"><div class="team' + (hA ? ' hl' : '') + '"><span class="names">' + team(d, g.a) + '</span></div><div class="vs">VS</div>' +
        '<div class="team' + (hB ? ' hl' : '') + '"><span class="names">' + team(d, g.b) + '</span></div></div>' +
        (g.level !== c.level ? '<div class="small muted" style="margin-top:8px">' + LV[c.level].label + ' court, helping out</div>' : '');
    }
    return '<div class="card court ' + cls + (c.off ? ' off' : '') + '">' + head + body + '</div>';
  }

  function queueCol(L4, d, now, limit, hlIds) {
    var q = d.queues[L4];
    var items = q.slice(0, limit || q.length).map(function (id, i) {
      var p = d.players[id], m = mins(p.queuedAt, now);
      var hl = hlIds && hlIds.indexOf(id) >= 0;
      return '<li class="' + (i < 4 ? 'next' : '') + (hl ? ' hl' : '') + '"><span class="pos">' + (i + 1) + '</span>' + esc(p.name) +
        '<span class="w' + (m >= LONG_WAIT ? ' long' : '') + '">' + (m < 1 ? 'now' : m + 'm') + '</span></li>';
    }).join('');
    var more = limit && q.length > limit ? '<li class="empty">+' + (q.length - limit) + ' more</li>' : '';
    return '<div class="card queue"><h3>' + chip(L4) + '<span class="count">' + q.length + ' waiting</span></h3>' +
      (q.length ? '<ol class="qlist">' + items + more + '</ol>' : '<div class="empty">No one waiting</div>') + '</div>';
  }

  function prizeBar(d) {
    var S = d.settings, left = Math.max(0, S.maxWinners - d.champions.length);
    var txt = S.maxWinners > 0
      ? 'Win <strong>' + S.streakTarget + ' straight games</strong> on The Summit (Courts ' + summitCourts(d) + ') to win a prize. <strong>' + left + ' of ' + S.maxWinners + '</strong> prizes left.'
      : 'Climb to The Summit and stay there.';
    return '<div class="prize">' + window.LOGO_ICON + '<div>' + txt + '</div></div>';
  }
  function summitCourts(d) {
    return d.settings.courts.filter(function (c) { return c.level === 4; }).map(function (c) { return c.id; }).join(' & ') || '—';
  }

  function streakList(d, limit) {
    var S = d.settings;
    var ps = d.list.filter(function (p) { return p.level === 4 && p.status !== 'left'; })
      .sort(function (a, b) { return (b.streak - a.streak) || a.name.localeCompare(b.name); });
    if (!ps.length) return '<div class="card empty">No one has reached The Summit yet.</div>';
    if (limit) ps = ps.slice(0, limit);
    return '<div class="streaks">' + ps.map(function (p) {
      var dots = ''; for (var i = 0; i < S.streakTarget; i++) dots += '<span class="dot' + (i < Math.min(p.streak, S.streakTarget) ? ' on' : '') + '"></span>';
      return '<div class="card streak"><b>' + esc(p.name) + '</b>' + (p.champion ? ' <span class="chip l4">Champion</span>' : '') +
        '<span class="dots" role="img" aria-label="' + p.streak + ' of ' + S.streakTarget + ' straight Summit wins">' + dots + '</span></div>';
    }).join('') + '</div>';
  }

  function champCards(d, slots) {
    var S = d.settings;
    var html = d.champions.map(function (c, i) {
      var p = d.players[c.id]; if (!p) return '';
      var ph = store.photos[c.id] ? '<img src="' + store.photos[c.id] + '" alt="' + esc(p.name) + '">' : '<span class="ini">' + esc(initials(p.name)) + '</span>';
      return '<div class="champ"><div class="ph">' + ph + '</div><div class="info"><div class="lb">Summit Champion #' + (i + 1) + '</div><div class="nm">' + esc(p.name) +
        '</div><div class="small" style="color:#E9D9F5">' + clock(c.at) + '</div></div></div>';
    }).join('');
    if (slots) for (var i = d.champions.length; i < S.maxWinners; i++) html += '<div class="slot"><b>#' + (i + 1) + '</b>Your photo here.<br>Win ' + S.streakTarget + ' straight on The Summit.</div>';
    return html ? '<div class="champs">' + html + '</div>' : '';
  }

  function statusLine(d, p, now) {
    if (p.status === 'playing') return 'On <b>Court ' + p.court + '</b> now, playing ' + LV[p.level].label;
    if (p.status === 'resting') return 'Resting. Tell the host when you are ready.';
    if (p.status === 'left') return 'Checked out';
    var pos = d.queues[p.level].indexOf(p.id) + 1;
    return '<b>#' + pos + '</b> in line at ' + LV[p.level].label + ' (waiting ' + mins(p.queuedAt, now) + ' min)' + (pos <= 4 ? '. <b>You are up next, get your paddle ready!</b>' : '');
  }

  /* ---------- public views ---------- */
  function viewBoard(d, now) {
    var q = ui.find.trim().toLowerCase(), hits = [], hlIds = null;
    if (q) { hits = d.list.filter(function (p) { return p.name.toLowerCase().indexOf(q) >= 0; }).slice(0, 6); hlIds = hits.map(function (p) { return p.id; }); }
    var me = q ? (hits.length ? hits.map(function (p) {
      return '<div class="card"><span class="big">' + esc(p.name) + '</span>' + chip(p.level) + (p.champion ? '<span class="chip l4">Champion</span>' : '') +
        '<span>' + statusLine(d, p, now) + '</span><span class="muted small">W ' + p.wins + ' · L ' + p.losses + (p.level === 4 ? ' · Summit streak ' + p.streak + '/' + d.settings.streakTarget : '') + '</span></div>';
    }).join('') : '<div class="card muted">No player by that name yet. Ask the host to check you in.</div>') : '';
    var playing = d.active.length * 4, waiting = [1, 2, 3, 4].reduce(function (a, l) { return a + d.queues[l].length; }, 0);
    var html = '';
    if (!d.list.length) html += '<div class="card" style="margin-bottom:14px"><h2 style="color:var(--green)">Check-in is open</h2><p class="muted" style="margin:6px 0 0">See the host to get on the ladder. This page updates live, so keep it open on your phone.</p></div>';
    html += '<div class="find"><label class="sr" for="find">Find your name</label><input id="find" type="search" data-keep="find" placeholder="Find your name: where am I in line?" autocomplete="off" value="' + esc(ui.find) + '"></div>';
    html += '<div class="me">' + me + '</div>';
    html += '<div class="section">' + prizeBar(d) + '</div>';
    html += '<div class="section"><div class="sec-head"><h2>Courts</h2><span class="sub">' + playing + ' playing · ' + waiting + ' waiting</span></div><div class="grid courts">' +
      d.courts.map(function (c) { return courtCard(c, d, now, hlIds); }).join('') + '</div></div>';
    html += '<div class="section"><div class="sec-head"><h2>Next up</h2><span class="sub">First 4 in each line go on the next free court</span></div><div class="grid queues">' +
      [4, 3, 2, 1].map(function (l) { return queueCol(l, d, now, 0, hlIds); }).join('') + '</div></div>';
    html += '<div class="section"><div class="sec-head"><h2>Summit streaks</h2><span class="sub">Straight wins on The Summit</span></div>' + streakList(d) + '</div>';
    if (d.champions.length) html += '<div class="section"><div class="sec-head"><h2>Summit Champions</h2></div>' + champCards(d, false) + '</div>';
    return html;
  }

  function standings(d) {
    return d.list.filter(function (p) { return p.games > 0 || p.status !== 'left'; }).sort(function (a, b) {
      return (b.wins - a.wins) || (a.losses - b.losses) || (b.best - a.best) || a.name.localeCompare(b.name);
    });
  }
  function viewLeaderboard(d) {
    var rows = standings(d), rank = 0, prev = null;
    var body = rows.map(function (p, i) {
      if (!prev || prev.wins !== p.wins || prev.losses !== p.losses) rank = i + 1; prev = p;
      var pct = p.games ? Math.round(p.wins / p.games * 100) + '%' : '–';
      return '<tr class="' + (rank <= 3 ? 'top3' : '') + '"><td>' + rank + '</td><td><b>' + esc(p.name) + '</b>' + (p.champion ? ' <span class="chip l4">Champion</span>' : '') +
        (p.status === 'left' ? ' <span class="chip ghost">Left</span>' : '') + '</td><td>' + chip(p.level) + '</td><td class="num"><b>' + p.wins + '</b></td><td class="num">' + p.losses +
        '</td><td class="num">' + p.games + '</td><td class="num">' + pct + '</td><td class="num">' + p.best + '</td></tr>';
    }).join('');
    return '<div class="sec-head"><h2>Leaderboard</h2><span class="sub">Most wins first; ties go to fewer losses</span></div>' +
      (rows.length ? '<div class="tbl-wrap"><table><thead><tr><th>#</th><th>Player</th><th>Level now</th><th class="num">W</th><th class="num">L</th><th class="num">Games</th><th class="num">Win %</th><th class="num">Best Summit streak</th></tr></thead><tbody>' + body + '</tbody></table></div>'
        : '<div class="card muted">No games yet.</div>');
  }

  function viewChampions(d) {
    return '<div class="sec-head"><h2>Summit Champions</h2><span class="sub">' + esc(prettyDate(store.state.session.date)) + '</span></div>' +
      prizeBar(d) + '<div class="section">' + (champCards(d, true) || '<div class="card muted">Prizes are turned off for this session.</div>') + '</div>';
  }

  function viewTV(d, now) {
    var waiting = [1, 2, 3, 4].reduce(function (a, l) { return a + d.queues[l].length; }, 0);
    return '<div class="tvwrap"><div class="tvhead">' + window.LOGO_FULL + '<div class="msg">' + esc(store.state.session.name) + '<br>Find your name on your phone at this site</div><div class="clock">' + clock(now) + '</div></div>' +
      '<div><div class="sec-head"><h2>Courts</h2><span class="sub">' + d.active.length * 4 + ' playing · ' + waiting + ' waiting</span></div><div class="grid courts">' +
      d.courts.map(function (c) { return courtCard(c, d, now); }).join('') + '</div>' +
      '<div class="section"><div class="sec-head"><h2>Next up</h2></div><div class="grid queues">' + [4, 3, 2, 1].map(function (l) { return queueCol(l, d, now, 6); }).join('') + '</div></div></div>' +
      '<div><div class="sec-head"><h2>Summit streaks</h2><span class="sub">' + d.settings.streakTarget + ' straight wins for a prize</span></div>' + streakList(d, 6) +
      '<div class="section"><div class="sec-head"><h2>Champions</h2><span class="sub">' + Math.max(0, d.settings.maxWinners - d.champions.length) + ' prizes left</span></div>' + champCards(d, true) + '</div></div></div>';
  }

  /* ---------- host view ---------- */
  function renderControl(el, d, now, fresh) {
    if (!canEdit()) { if (fresh || !el.querySelector('.login')) el.innerHTML = loginView(); return; }
    if (fresh || !document.getElementById('ctl-dyn')) {
      el.innerHTML = '<div class="checkin"><h2>Check in a player</h2><form id="ci"><label class="sr" for="ci-name">Player name</label>' +
        '<input id="ci-name" type="text" placeholder="Type a name, press Enter" autocomplete="off" autocapitalize="words" enterkeyhint="done" required>' +
        '<label class="sr" for="ci-level">Starting level</label><select id="ci-level"><option value="auto">Auto (shortest wait)</option><option value="1">Level 1 · Challenger</option><option value="2">Level 2 · Contender</option><option value="3">Level 3 · Elite</option></select>' +
        '<button class="btn sun" type="submit">Add</button></form><div class="hint">Auto picks the level (1 to 3) where he gets on court soonest. The Summit is earned, never a starting level.</div></div>' +
        '<div id="ctl-dyn"></div>';
    }
    var dyn = document.getElementById('ctl-dyn');
    var warn = (!DEMO && store.official === false) ? '<div class="warnbox" style="margin-top:12px">You are signed in as ' + esc(store.user.email) + ', which is not on the officials list. Changes will be refused. Use an official account or add this email to pys_is_official() in Supabase.</div>' : '';
    var counts = { courts: d.active.length, results: d.finished.length, players: d.list.filter(function (p) { return p.status !== 'left'; }).length, champions: d.champions.length };
    var tabs = [['courts', 'Courts'], ['results', 'Results'], ['players', 'Players'], ['champions', 'Champions'], ['settings', 'Settings']];
    var html = warn + '<div class="tabs" role="tablist">' + tabs.map(function (t) {
      return '<button role="tab" aria-selected="' + (ui.tab === t[0]) + '" class="' + (ui.tab === t[0] ? 'on' : '') + '" data-act="tab" data-tab="' + t[0] + '">' + t[1] +
        (counts[t[0]] ? '<span class="badge">' + counts[t[0]] + '</span>' : '') + '</button>';
    }).join('') + '</div>';
    html += { courts: ctlCourts, results: ctlResults, players: ctlPlayers, champions: ctlChampions, settings: ctlSettings }[ui.tab](d, now);
    keepRender(dyn, html);
  }

  function pairings(g) {
    var f = g.a.concat(g.b).slice().sort();
    return [[[f[0], f[1]], [f[2], f[3]]], [[f[0], f[2]], [f[1], f[3]]], [[f[0], f[3]], [f[1], f[2]]]];
  }
  function samePair(x, y) { return x.slice().sort().join() === y.slice().sort().join(); }
  function currentPairing(g, ps) {
    for (var i = 0; i < ps.length; i++) if (samePair(ps[i][0], g.a) || samePair(ps[i][1], g.a)) return i;
    return 0;
  }
  function partnersSelect(d, g) {
    var ps = pairings(g), cur = currentPairing(g, ps);
    return '<div class="court-actions"><label class="small muted" for="pt-' + g.id + '" style="font-weight:800">Partners</label><select id="pt-' + g.id + '" data-change="teams" data-g="' + g.id + '" style="width:100%">' +
      ps.map(function (p, i) { return '<option value="' + i + '"' + (i === cur ? ' selected' : '') + '>' + team(d, p[0]) + '  vs  ' + team(d, p[1]) + '</option>'; }).join('') + '</select></div>';
  }
  function fixResultSelect(d, g) {
    var ps = pairings(g), cur = currentPairing(g, ps), opts = '';
    var winTeam = g.winner === 'A' ? g.a : g.b;
    ps.forEach(function (p, i) {
      [0, 1].forEach(function (w) {
        var sel = i === cur && samePair(p[w], winTeam);
        opts += '<option value="' + i + ':' + w + '"' + (sel ? ' selected' : '') + '>' + team(d, p[w]) + ' beat ' + team(d, p[1 - w]) + '</option>';
      });
    });
    return '<label class="sr" for="fx-' + g.id + '">Fix teams and winner</label><select id="fx-' + g.id + '" data-change="fixresult" data-g="' + g.id + '" title="Fix teams">' + opts + '</select>';
  }
  function ctlCourts(d, now) {
    var waiting = [1, 2, 3, 4].reduce(function (a, l) { return a + d.queues[l].length; }, 0);
    var resting = d.list.filter(function (p) { return p.status === 'resting'; }).length;
    var head = '<div class="row section"><b>' + d.active.length * 4 + ' playing · ' + waiting + ' waiting · ' + resting + ' resting</b><span class="spacer"></span>' +
      (!d.settings.autoFill ? '<button class="btn sun" data-act="fill">Call next groups</button>' : '<span class="small muted">Next groups are called automatically</span>') + '</div>';
    var cards = d.courts.map(function (c) {
      var g = c.game;
      var top = '<div class="court-head"><div class="court-no"><small>COURT</small>' + c.id + '</div>' + (g ? chip(g.level) : '<span class="chip ghost">' + LV[c.level].label + '</span>') +
        (g ? '<span class="time">' + mins(g.startedAt, now) + ' min</span>' : '') + '</div>';
      if (!g) return '<div class="card court' + (c.off ? ' off' : '') + '">' + top + '<div class="idle">' + (c.off ? 'Court closed' : 'Waiting for 4 players at one level') + '</div>' +
        '<div class="court-actions"><button class="btn light small" data-act="court" data-c="' + c.id + '">' + (c.off ? 'Open court' : 'Close court') + '</button></div></div>';
      function row(side, ids) {
        return '<div class="ctl-team"><div class="team"><span class="names">' + team(d, ids) + '</span></div>' +
          '<input class="score" type="number" inputmode="numeric" min="0" max="' + (g.level === 4 ? 9 : 11) + '" placeholder="pts" aria-label="Points for ' + team(d, ids) + '" data-keep="s' + side + '-' + g.id + '">' +
          '<button class="btn win" data-act="win" data-g="' + g.id + '" data-w="' + side + '">Won</button></div>';
      }
      var opts = g.a.concat(g.b).map(function (id) { return '<option value="' + id + '">' + nm(d, id) + '</option>'; }).join('');
      return '<div class="card court ' + LV[g.level].cls + '">' + top + '<div class="teams">' + row('A', g.a) + '<div class="vs">VS</div>' + row('B', g.b) + '</div>' +
        partnersSelect(d, g) +
        '<div class="court-actions"><label class="sr" for="rp-' + g.id + '">Replace a no-show</label><select id="rp-' + g.id + '" data-change="replace" data-g="' + g.id + '"><option value="">No-show? Replace…</option>' + opts + '</select>' +
        '<button class="btn warn small" data-act="cancel" data-g="' + g.id + '">Cancel game</button></div></div>';
    }).join('');
    return head + '<div class="grid courts ctl">' + cards + '</div>' +
      '<div class="section"><div class="sec-head"><h2>Lines</h2></div><div class="grid queues">' + [4, 3, 2, 1].map(function (l) { return queueCol(l, d, now); }).join('') + '</div></div>';
  }

  function ctlResults(d) {
    var games = store.state.games.filter(function (g) { return g.endedAt; }).sort(function (a, b) { return b.endedAt - a.endedAt; });
    var shown = ui.allResults ? games : games.slice(0, 40);
    if (!games.length) return '<div class="card muted section">No finished games yet. Tap “Won” on a court to record one.</div>';
    var list = shown.map(function (g) {
      var wA = g.winner === 'A';
      var sc = (g.sa != null || g.sb != null) ? (g.sa == null ? '–' : g.sa) + '–' + (g.sb == null ? '–' : g.sb) : '';
      return '<div class="card res' + (g.void ? ' void' : '') + '"><div class="t">' + clock(g.endedAt) + '<br>Court ' + g.court + '</div><div>' + chip(g.level) +
        (g.edited ? ' <span class="chip ghost">Edited</span>' : '') + (g.void ? ' <span class="chip ghost">Voided</span>' : '') +
        '<div class="' + (wA ? 'w' : 'l') + '">' + (wA ? 'WON · ' : '') + team(d, g.a) + '</div><div class="' + (!wA ? 'w' : 'l') + '">' + (!wA ? 'WON · ' : '') + team(d, g.b) + '</div>' +
        (sc ? '<div class="small muted">Score ' + sc + '</div>' : '') + '</div><div class="row" style="justify-content:flex-end">' +
        (g.void ? '<button class="btn light small" data-act="restore" data-g="' + g.id + '">Restore</button>' :
          fixResultSelect(d, g) + '<button class="btn light small" data-act="swapwin" data-g="' + g.id + '">Swap winner</button><button class="btn light small" data-act="editscore" data-g="' + g.id + '">Edit score</button><button class="btn warn small" data-act="void" data-g="' + g.id + '">Void</button>') +
        '</div></div>';
    }).join('');
    return '<p class="small muted">Fixing a result updates wins, levels, Summit streaks and champions right away. Players already back on court keep playing.</p><div class="res-list">' + list + '</div>' +
      (games.length > shown.length ? '<p><button class="btn light" data-act="allres">Show all ' + games.length + ' results</button></p>' : '');
  }

  function ctlPlayers(d, now) {
    var q = ui.psearch.trim().toLowerCase();
    var ps = d.list.slice().sort(function (a, b) { return (a.status === 'left') - (b.status === 'left') || a.name.localeCompare(b.name); })
      .filter(function (p) { return !q || p.name.toLowerCase().indexOf(q) >= 0; });
    var rows = ps.map(function (p) {
      var st = p.status === 'playing' ? 'Court ' + p.court : p.status === 'queue' ? '#' + (d.queues[p.level].indexOf(p.id) + 1) + ' in line · ' + mins(p.queuedAt, now) + 'm' : p.status === 'resting' ? (p.champion ? 'Champion · resting' : 'Resting') : 'Left';
      var lvl = p.status === 'playing' ? chip(p.level) : '<label class="sr" for="lv-' + p.id + '">Level for ' + esc(p.name) + '</label><select id="lv-' + p.id + '" data-change="setlevel" data-p="' + p.id + '">' +
        [1, 2, 3, 4].map(function (l) { return '<option value="' + l + '"' + (l === p.level ? ' selected' : '') + '>' + LV[l].label + '</option>'; }).join('') + '</select>';
      var acts = p.status === 'playing' ? '' :
        (p.status === 'left' ? '<button class="btn light small" data-act="return" data-p="' + p.id + '">Check back in</button>' :
          '<button class="btn light small" data-act="rest" data-p="' + p.id + '" data-v="' + (p.status === 'resting' ? 0 : 1) + '">' + (p.status === 'resting' ? 'Back in line' : 'Rest') + '</button>' +
          '<button class="btn light small" data-act="leave" data-p="' + p.id + '">Check out</button>');
      return '<tr><td><b>' + esc(p.name) + '</b>' + (p.champion ? ' <span class="chip l4">Champion</span>' : '') + '</td><td>' + lvl + '</td><td>' + st + '</td><td class="num">' + p.wins + '–' + p.losses +
        '</td><td class="num">' + p.streak + '</td><td><div class="row">' + acts + '<button class="btn light small" data-act="rename" data-p="' + p.id + '">Rename</button></div></td></tr>';
    }).join('');
    return '<div class="row section"><label class="sr" for="psearch">Search players</label><input id="psearch" type="search" data-keep="psearch" placeholder="Search players" style="flex:1" value="' + esc(ui.psearch) + '"></div>' +
      '<p class="small muted">Changing a level moves him to that line (keeps his place in time). Resting players are skipped until they are back in line.</p>' +
      (ps.length ? '<div class="tbl-wrap"><table><thead><tr><th>Player</th><th>Level</th><th>Status</th><th class="num">W–L</th><th class="num">Summit streak</th><th>Actions</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '<div class="card muted">No players yet.</div>');
  }

  function ctlChampions(d) {
    var S = d.settings;
    var champs = d.champions.map(function (c, i) {
      var p = d.players[c.id], ph = store.photos[c.id];
      return '<div class="card row"><div style="width:84px;height:84px;border-radius:12px;overflow:hidden;background:var(--green);display:flex;align-items:center;justify-content:center;flex:none">' +
        (ph ? '<img src="' + ph + '" alt="" style="width:100%;height:100%;object-fit:cover">' : '<span style="font-family:var(--head);color:var(--sun);font-size:30px">' + esc(initials(p.name)) + '</span>') +
        '</div><div style="flex:1;min-width:160px"><div class="small muted">Champion #' + (i + 1) + ' · ' + clock(c.at) + '</div><b style="font-size:17px">' + esc(p.name) + '</b></div>' +
        '<label class="btn sun small" style="cursor:pointer">' + (ph ? 'Change photo' : 'Upload photo') + '<input type="file" accept="image/*" class="sr" data-change="photo" data-p="' + c.id + '"></label>' +
        (ph ? '<button class="btn light small" data-act="delphoto" data-p="' + c.id + '">Remove photo</button>' : '') + '</div>';
    }).join('');
    var close = d.list.filter(function (p) { return !p.champion && p.level === 4 && p.streak > 0 && p.status !== 'left'; })
      .sort(function (a, b) { return b.streak - a.streak; }).map(function (p) { return esc(p.name) + ' (' + p.streak + '/' + S.streakTarget + ')'; }).join(', ');
    return '<p class="small muted section">Champions are added automatically when someone wins ' + S.streakTarget + ' straight on The Summit (' + d.champions.length + ' of ' + S.maxWinners + ' prizes taken). Take a photo, then upload it here. It appears on the Champions page and the TV.</p>' +
      (champs ? '<div class="res-list">' + champs + '</div>' : '<div class="card muted">No champions yet.</div>') +
      (close ? '<p class="section"><b>Getting close:</b> ' + close + '</p>' : '');
  }

  function ctlSettings(d) {
    var S = d.settings, s = store.state.session;
    var map = S.courts.map(function (c) {
      return '<div class="field"><label for="cm-' + c.id + '">Court ' + c.id + '</label><select id="cm-' + c.id + '" data-change="courtlevel" data-c="' + c.id + '">' +
        [0, 1, 2, 3, 4].map(function (l) { return '<option value="' + l + '"' + (l === c.level ? ' selected' : '') + '>' + LV[l].label + '</option>'; }).join('') + '</select></div>';
    }).join('');
    return '<div class="section card"><div class="sec-head"><h2>Session</h2></div><div class="form-grid">' +
      '<div class="field"><label for="st-name">Event name</label><input id="st-name" type="text" data-keep="st-name" data-change="set" data-k="name" value="' + esc(s.name) + '"></div>' +
      '<div class="field"><label for="st-date">Date</label><input id="st-date" type="date" data-change="set" data-k="date" value="' + esc(s.date) + '"></div>' +
      '<div class="field"><label for="st-time">Time</label><input id="st-time" type="text" data-keep="st-time" data-change="set" data-k="time" placeholder="8:00 AM – 1:00 PM" value="' + esc(s.time || '') + '"></div>' +
      '<div class="field"><label for="st-target">Straight Summit wins for a prize</label><input id="st-target" type="number" min="1" max="20" data-change="set" data-k="streakTarget" value="' + S.streakTarget + '"></div>' +
      '<div class="field"><label for="st-max">Number of prizes</label><input id="st-max" type="number" min="0" max="50" data-change="set" data-k="maxWinners" value="' + S.maxWinners + '"></div>' +
      '</div><div class="section" style="display:grid;gap:12px">' +
      '<label class="check"><input type="checkbox" data-change="set" data-k="autoFill"' + (S.autoFill ? ' checked' : '') + '><span>Call the next group automatically when a court frees up</span></label>' +
      '<label class="check"><input type="checkbox" data-change="set" data-k="summitOnly"' + (S.summitOnly ? ' checked' : '') + '><span>Summit games only on Summit courts (other courts still help the busy lower levels)</span></label>' +
      '</div></div>' +
      '<div class="section card"><div class="sec-head"><h2>Court levels</h2><span class="sub">Court 10 is The Summit court. Flexible courts take the group that has waited longest, at any level.</span></div><div class="court-map">' + map + '</div></div>' +
      '<div class="section card"><div class="sec-head"><h2>Downloads</h2></div><div class="row"><button class="btn light" data-act="csv-standings">Standings (CSV)</button><button class="btn light" data-act="csv-games">All games (CSV)</button></div></div>' +
      (DEMO ? '<div class="section card"><div class="sec-head"><h2>Practice tools</h2><span class="sub">Only in practice mode</span></div><div class="row"><button class="btn light" data-act="demo-add">Add 40 sample players</button><button class="btn light" data-act="demo-play">Finish all games randomly</button></div></div>' : '') +
      '<div class="section card"><div class="sec-head"><h2>New ladder day</h2><span class="sub">Clears players, games and champion photos. Settings stay.</span></div><button class="btn warn" data-act="newsession">Start a new session</button></div>' +
      (!DEMO ? '<div class="section row"><span class="muted small">Signed in as ' + esc(store.user.email) + '</span><button class="btn light small" data-act="signout">Sign out</button></div>' : '');
  }

  function loginView() {
    return '<div class="card login"><h2 style="color:var(--green);margin-bottom:6px">Host sign-in</h2><p class="muted small" style="margin-top:0">Use an official account (the same one as PYS Open / Sunrise Anniversary).</p>' +
      '<form id="login"><div class="field"><label for="lg-email">Email</label><input id="lg-email" type="email" autocomplete="username" required></div>' +
      '<div class="field"><label for="lg-pass">Password</label><input id="lg-pass" type="password" autocomplete="current-password"></div>' +
      '<button class="btn" type="submit">Sign in</button><button class="btn light" type="button" data-act="magic">Email me a sign-in link instead</button></form></div>';
  }

  /* ---------- CSV ---------- */
  function download(name, rows) {
    var csv = rows.map(function (r) { return r.map(function (v) { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','); }).join('\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
  }
  function pname(d, id) { return d.players[id] ? d.players[id].name : id; }

  /* ---------- events ---------- */
  document.addEventListener('input', function (e) {
    if (e.target.id === 'find') { ui.find = e.target.value; renderView(false); }
    if (e.target.id === 'psearch') { ui.psearch = e.target.value; renderView(false); }
  });

  document.addEventListener('submit', function (e) {
    if (e.target.id === 'ci') {
      e.preventDefault();
      var inp = document.getElementById('ci-name'), lvl = document.getElementById('ci-level').value, name = inp.value;
      var add = function (allowDup) {
        return act('addPlayer', { name: name, level: lvl, allowDup: allowDup }).then(function (info) {
          inp.value = ''; inp.focus();
          var d = D(), p = d.players[info.id];
          toast(p.status === 'playing' ? p.name + ' → Court ' + p.court + ' now (' + LV[p.level].label + ')'
            : p.name + ' added to ' + LV[p.level].label + ', #' + (d.queues[p.level].indexOf(p.id) + 1) + ' in line');
        }, function (err) {
          if (err.code === 'dup' && confirm(err.message + '. Add another player with the same name?')) return add(true);
          if (err.code !== 'dup') toast(friendly(err), true);
        });
      };
      add(false);
    }
    if (e.target.id === 'login') {
      e.preventDefault();
      var email = document.getElementById('lg-email').value.trim(), pass = document.getElementById('lg-pass').value;
      if (!pass) { toast('Type your password, or use the sign-in link', true); return; }
      sb.auth.signInWithPassword({ email: email, password: pass }).then(function (r) {
        if (r.error) toast(r.error.message, true); else toast('Signed in');
      });
    }
  });

  document.addEventListener('change', function (e) {
    var t = e.target, k = t.getAttribute('data-change'); if (!k) return;
    var d = D();
    if (k === 'teams' || k === 'fixresult') {
      var gm = store.state.games.filter(function (x) { return x.id === t.getAttribute('data-g'); })[0];
      if (!gm) return;
      var parts = String(t.value).split(':'), p = pairings(gm)[+parts[0]];
      if (k === 'teams') {
        run('setTeams', { id: gm.id, a: p[0], b: p[1] }, function () { return 'Partners updated: ' + (team(D(), p[0]) + ' vs ' + team(D(), p[1])).replace(/&amp;/g, '&'); });
      } else {
        var w = +parts[1];
        var args = { id: gm.id, a: p[w], b: p[1 - w], winner: 'A' };
        if (gm.sa != null || gm.sb != null) { var hi = Math.max(gm.sa || 0, gm.sb || 0), lo = Math.min(gm.sa || 0, gm.sb || 0); args.sa = hi; args.sb = lo; }
        run('setTeams', args, 'Result fixed. Wins, levels and streaks updated.');
      }
      return;
    }
    if (k === 'replace' && t.value) {
      var out = t.value;
      if (!confirm('Replace ' + pname(d, out) + ' with the next player in line? ' + pname(d, out) + ' will be marked as resting.')) { t.value = ''; return; }
      run('replacePlayer', { gameId: t.getAttribute('data-g'), pid: out }, function (info) { return pname(D(), info.inId) + ' is in for ' + pname(d, out); });
    }
    if (k === 'setlevel') run('setLevel', { id: t.getAttribute('data-p'), level: t.value }, function () { return pname(d, t.getAttribute('data-p')) + ' moved to ' + LV[+t.value].label; });
    if (k === 'courtlevel') run('setCourtLevel', { court: +t.getAttribute('data-c'), level: t.value }, 'Court ' + t.getAttribute('data-c') + ' is now ' + LV[+t.value].label);
    if (k === 'set') {
      var o = {}; o[t.getAttribute('data-k')] = t.type === 'checkbox' ? t.checked : t.value;
      run('updateSettings', o, 'Saved').then(function () { if (o.name || o.date || o.time !== undefined) shell(); });
    }
    if (k === 'photo' && t.files && t.files[0]) {
      toast('Uploading photo…');
      savePhoto(t.getAttribute('data-p'), t.files[0]).then(function () { toast('Photo added to the Champions wall'); }, function (err) { toast(friendly(err), true); });
    }
  });

  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]'); if (!b) return;
    var a = b.getAttribute('data-act'), g = b.getAttribute('data-g'), p = b.getAttribute('data-p'), d = D();
    var game = g ? store.state.games.filter(function (x) { return x.id === g; })[0] : null;
    if (a === 'tab') { ui.tab = b.getAttribute('data-tab'); renderView(false); return; }
    if (a === 'allres') { ui.allResults = true; renderView(false); return; }
    if (a === 'win') {
      var w = b.getAttribute('data-w');
      var T = game && game.level === 4 ? 9 : 11;
      var ia = document.querySelector('[data-keep="sA-' + g + '"]'), ib = document.querySelector('[data-keep="sB-' + g + '"]');
      var sa = ia ? ia.value : '', sbv = ib ? ib.value : '';
      if (sa === '' || sbv === '') { toast('Enter both scores before tapping Won', true); return; }
      var ws = w === 'A' ? +sa : +sbv, ls = w === 'A' ? +sbv : +sa;
      if (ws !== T || ls >= T) { toast('Game is to ' + T + ': the winner needs ' + T + ' and the other team fewer', true); return; }
      var winIds = w === 'A' ? game.a : game.b;
      run('finishGame', { id: g, winner: w, sa: sa, sb: sbv }, function (info) {
        var d2 = D(), msg = team(d2, winIds).replace(/&amp;/g, '&') + ' won on Court ' + game.court + '.';
        (info.started || []).forEach(function (gid) {
          var ng = d2.active.filter(function (x) { return x.id === gid; })[0];
          if (ng) msg += ' Court ' + ng.court + ': ' + (team(d2, ng.a) + ' vs ' + team(d2, ng.b)).replace(/&amp;/g, '&') + '.';
        });
        return msg;
      });
    }
    if (a === 'cancel' && confirm('Cancel this game? No result is recorded and the 4 players go back to the front of their line.')) run('voidGame', { id: g }, 'Game cancelled');
    if (a === 'court') run('toggleCourt', { court: +b.getAttribute('data-c') }, function (i) { return 'Court ' + b.getAttribute('data-c') + (i.off ? ' closed' : ' open'); });
    if (a === 'fill') run('fill', {}, function (i) { return i.started.length ? i.started.length + ' game(s) called' : 'No line has 4 players ready yet'; });
    if (a === 'swapwin' && game) run('editGame', game.sa != null || game.sb != null ? { id: g, winner: game.winner === 'A' ? 'B' : 'A', sa: game.sb, sb: game.sa } : { id: g, winner: game.winner === 'A' ? 'B' : 'A' }, 'Winner changed. Wins, levels and streaks updated.');
    if (a === 'editscore' && game) {
      var cur = (game.sa == null ? '' : game.sa) + '-' + (game.sb == null ? '' : game.sb);
      var v = prompt('Score as  first team - second team  (e.g. 11-7). Leave empty to clear.\n' + team(d, game.a).replace(/&amp;/g, '&') + '  vs  ' + team(d, game.b).replace(/&amp;/g, '&'), cur === '-' ? '' : cur);
      if (v === null) return;
      var m = v.trim() === '' ? ['', '', ''] : v.match(/^\s*(\d+)\s*[-–:\s]\s*(\d+)\s*$/);
      if (!m) { toast('Type it like 11-7', true); return; }
      var args = { id: g, sa: m[1], sb: m[2] };
      if (m[1] !== '' && +m[1] !== +m[2]) args.winner = +m[1] > +m[2] ? 'A' : 'B';
      run('editGame', args, 'Score updated');
    }
    if (a === 'void' && confirm('Void this result? It will no longer count for wins, levels or streaks.')) run('voidGame', { id: g }, 'Result voided');
    if (a === 'restore') run('restoreGame', { id: g }, 'Result restored');
    if (a === 'rest') run('setResting', { id: p, resting: b.getAttribute('data-v') === '1' }, function () { return pname(d, p) + (b.getAttribute('data-v') === '1' ? ' is resting' : ' is back in line'); });
    if (a === 'leave' && confirm('Check out ' + pname(d, p) + '? His results stay on the leaderboard.')) run('setLeft', { id: p, left: true }, pname(d, p) + ' checked out');
    if (a === 'return') run('setLeft', { id: p, left: false }, pname(d, p) + ' is back in line');
    if (a === 'rename') {
      var n = prompt('New name for ' + pname(d, p), pname(d, p));
      if (n && n.trim()) run('rename', { id: p, name: n }, 'Renamed');
    }
    if (a === 'delphoto' && confirm('Remove this photo?')) deletePhoto(p).then(function () { toast('Photo removed'); }, function (err) { toast(friendly(err), true); });
    if (a === 'newsession') {
      var typed = prompt('This clears all players, games and champion photos for today. Type NEW to confirm.');
      if (typed && typed.trim().toUpperCase() === 'NEW') {
        run('newSession', {}, 'New session started').then(function (ok) { if (ok) { seenChamps = []; clearPhotos().then(function () { shell(); }); } });
      }
    }
    if (a === 'csv-standings') {
      download('vespa-ladder-standings-' + store.state.session.date + '.csv', [['Rank', 'Player', 'Level now', 'Wins', 'Losses', 'Games', 'Best Summit streak', 'Champion']].concat(
        standings(d).map(function (x, i) { return [i + 1, x.name, LV[x.level].label, x.wins, x.losses, x.games, x.best, x.champion ? 'Yes' : '']; })));
    }
    if (a === 'csv-games') {
      download('vespa-ladder-games-' + store.state.session.date + '.csv', [['Game', 'Court', 'Level', 'Start', 'End', 'Team A', 'Team B', 'Winner', 'Score A', 'Score B', 'Voided']].concat(
        store.state.games.map(function (x) {
          return [x.id, x.court, LV[x.level].label, clock(x.startedAt), x.endedAt ? clock(x.endedAt) : '', pname(d, x.a[0]) + ' & ' + pname(d, x.a[1]), pname(d, x.b[0]) + ' & ' + pname(d, x.b[1]),
            x.winner || '', x.sa == null ? '' : x.sa, x.sb == null ? '' : x.sb, x.void ? 'Yes' : ''];
        })));
    }
    if (a === 'demo-add') {
      var first = ['Juan', 'Paolo', 'Mark', 'Kevin', 'Ana', 'Bea', 'Carlo', 'Dan', 'Ella', 'Franz', 'Gab', 'Hana', 'Ivan', 'Jas', 'Kiko', 'Lara', 'Migs', 'Nina', 'Oli', 'Pia'];
      var last = ['Santos', 'Reyes', 'Cruz', 'Garcia', 'Lim', 'Tan', 'Dizon', 'Lopez', 'Bautista', 'Ramos'];
      var s = store.state, now = Date.now();
      for (var i = 0; i < 40; i++) {
        var name = first[i % 20] + ' ' + last[(i * 7 + Math.floor(i / 20)) % 10];
        try { s = L.run(s, 'addPlayer', { name: name, allowDup: true }, now + i).state; } catch (er) { /* skip */ }
      }
      store.state = s; localStorage.setItem(KEY, JSON.stringify(s)); changed(); toast('40 sample players added');
    }
    if (a === 'demo-play') {
      var st = store.state, t = Date.now();
      L.derive(st, t).active.forEach(function (x, i) {
        var T = x.level === 4 ? 9 : 11, w = Math.random() < 0.5 ? 'A' : 'B', lose = Math.floor(Math.random() * T);
        st = L.run(st, 'finishGame', { id: x.id, winner: w, sa: w === 'A' ? T : lose, sb: w === 'B' ? T : lose }, t + i).state;
      });
      store.state = st; localStorage.setItem(KEY, JSON.stringify(st)); changed(); toast('All games finished');
    }
    if (a === 'magic') {
      var em = document.getElementById('lg-email').value.trim();
      if (!em) { toast('Type your email first', true); return; }
      sb.auth.signInWithOtp({ email: em, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname + '#/control' } }).then(function (r) {
        toast(r.error ? r.error.message : 'Check your email for the sign-in link', !!r.error);
      });
    }
    if (a === 'signout') sb.auth.signOut().then(function () { toast('Signed out'); });
  });

  /* ---------- start ---------- */
  window.addEventListener('hashchange', function () { shell(); window.scrollTo(0, 0); });
  window.addEventListener('storage', function (e) { if (DEMO && (e.key === KEY || e.key === PKEY)) { readDemo(); changed(); } });
  setInterval(function () {
    var a = document.activeElement;
    if (a && a.tagName === 'SELECT') return; // don't close an open dropdown
    renderView(false);
  }, 15000);

  function checkOfficial() {
    if (!store.user) { store.official = null; return; }
    sb.rpc('pys_is_official').then(function (r) { store.official = r.error ? null : !!r.data; renderView(true); });
  }

  shell();
  load().then(function () {
    seenChamps = D().champions.map(function (c) { return c.id; });
    return loadPhotos();
  }).then(function () { shell(); });

  if (!DEMO) {
    sb.auth.getSession().then(function (r) { store.user = r.data.session ? r.data.session.user : null; checkOfficial(); renderView(true); });
    sb.auth.onAuthStateChange(function (_e, session) {
      var had = !!store.user; store.user = session ? session.user : null;
      if (had !== !!store.user) { checkOfficial(); renderView(true); }
    });
    sb.channel('ladder').on('postgres_changes', { event: '*', schema: 'public', table: 'vespa_kv' }, function (pl) {
      var row = (pl.new && pl.new.key) ? pl.new : pl.old; if (!row) return;
      if (row.key === 'state') {
        if (pl.new && pl.new.value && pl.new.rev > store.rev) { store.state = pl.new.value; store.rev = pl.new.rev; changed(); }
        else load().then(function (c) { if (c) changed(); });
      } else if (row.key.indexOf('photo:') === 0) loadPhotos().then(changed);
    }).subscribe();
    setInterval(function () { load().then(function (c) { if (c) changed(); }); }, 20000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) load().then(function (c) { if (c) changed(); }); });
  }
})();
