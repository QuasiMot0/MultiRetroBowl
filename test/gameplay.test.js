'use strict';
/**
 * Gameplay sanity from a human's point of view: scripted "humans" using only the
 * public input API must be able to complete passes to open receivers, gain yards
 * running toward daylight, and tackle a carrier they run onto.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../shared/sim.js');

const DT = 1 / 30;
const P = (g, id) => g.players.find((p) => p.id === id);
const defs = (g) => g.players.filter((p) => p.side === 'def');
function until(g, f, cap = 20000) { for (let i = 0; i < cap && !f(g); i++) S.step(g, DT); return f(g); }

/** Yards gained by team 0 on the play that just ended (TD counts to the goal line). */
function gainOf(g, startBallOn, events) {
  if (events.includes('td')) return 100 - startBallOn;
  const p = g.pending;
  return (p.possession === 0 ? p.ballOn : 100 - p.ballOn) - startBallOn;
}

test('human QB: a well-aimed throw to an open receiver usually completes', () => {
  const tally = { catch: 0, int: 0, inc: 0 };
  let n = 0;
  const plays = ['slant', 'screen', 'deep'];
  const covs = ['man', 'zone', 'blitz'];
  for (let i = 0; i < 45; i++) {
    const g = S.createGame({ humans: [true, true], seed: 1000 + i * 37 });
    const play = plays[i % 3], cov = covs[Math.floor(i / 3) % 3];
    S.input(g, 0, { t: 'pick', play });
    S.input(g, 1, { t: 'pick', play: cov });
    until(g, (x) => x.phase === 'live');
    // a human gets rid of it quickly against the blitz
    const at = cov === 'blitz' ? 0.8 : (play === 'deep' ? 1.8 : 1.3);
    until(g, (x) => x.phase !== 'live' || x.liveT >= at);
    if (g.phase !== 'live' || g.ball.holder !== 'QB') continue;
    const qb = P(g, 'QB');
    let best = null;
    for (const id of ['WR1', 'WR2', 'TE', 'RB']) {
      const r = P(g, id);
      let open = Infinity;
      for (const d of defs(g)) open = Math.min(open, Math.hypot(d.x - r.x, d.y - r.y));
      if (!best || open > best.open) best = { r, open };
    }
    if (best.open < 2.5) continue; // nobody open: a human would hold it
    const T = S.passFlightTime(Math.hypot(best.r.x - qb.x, best.r.y - qb.y));
    S.input(g, 0, { t: 'throw', x: best.r.x + best.r.vx * T, y: best.r.y + best.r.vy * T });
    assert.equal(g.ball.state, 'air');
    S.snapshot(g);
    const ev = [];
    while (g.phase === 'live' && g.ball.state === 'air') { S.step(g, DT); ev.push(...S.snapshot(g).events); }
    n++;
    tally[ev.includes('catch') ? 'catch' : ev.includes('int') ? 'int' : 'inc']++;
  }
  assert.ok(n >= 30, 'enough open-receiver throws: ' + n);
  assert.ok(tally.catch / n >= 0.75, 'completion rate to open receivers: ' + JSON.stringify(tally));
  assert.ok(tally.int / n <= 0.1, 'open throws rarely picked: ' + JSON.stringify(tally));
});

test('human QB: throwing into tight man coverage is risky', () => {
  // throw at the spot of the defender shadowing a receiver before the receiver breaks open
  const cases = [['deep', 'CB1', 0.9], ['slant', 'LB', 1.2]];
  let ints = 0, n = 0;
  for (let i = 0; i < 40; i++) {
    const [play, cover, at] = cases[i % 2];
    const g = S.createGame({ humans: [true, true], seed: 500 + i });
    S.input(g, 0, { t: 'pick', play });
    S.input(g, 1, { t: 'pick', play: 'man' });
    until(g, (x) => x.phase === 'live');
    until(g, (x) => x.phase !== 'live' || x.liveT >= at);
    if (g.phase !== 'live' || g.ball.holder !== 'QB') continue;
    const d = P(g, cover), qb = P(g, 'QB');
    const T = S.passFlightTime(Math.hypot(d.x - qb.x, d.y - qb.y));
    S.input(g, 0, { t: 'throw', x: d.x + d.vx * T, y: d.y + d.vy * T });
    S.snapshot(g);
    const ev = [];
    while (g.phase === 'live' && g.ball.state === 'air') { S.step(g, DT); ev.push(...S.snapshot(g).events); }
    n++;
    if (ev.includes('int')) ints++;
  }
  assert.ok(n >= 30);
  assert.ok(ints / n >= 0.25, `throws into coverage should get picked sometimes (${ints}/${n})`);
  assert.ok(ints / n <= 0.8, `but not always (${ints}/${n})`);
});

test('a contested deep catch is less reliable and more likely to be intercepted', () => {
  const outcomes = (yards, covered) => {
    const tally = { catch: 0, int: 0, incomplete: 0 };
    for (let seed = 1; seed <= 512; seed++) {
      const g = S.createGame({ humans: [true, true], seed });
      S.input(g, 0, { t: 'pick', play: 'deep' });
      S.input(g, 1, { t: 'pick', play: 'man' });
      until(g, (x) => x.phase === 'live');
      const qb = P(g, 'QB'), x = qb.x + yards, y = qb.y;
      S.input(g, 0, { t: 'throw', x, y });
      assert.equal(g.ball.state, 'air');
      g.ball.airT = g.ball.dur;
      for (const p of g.players) Object.assign(p, { x: 10, y: 5, vx: 0, vy: 0, svx: 0, svy: 0 });
      Object.assign(P(g, 'WR1'), { x, y: y + 0.5 });
      Object.assign(P(g, 'CB1'), { x, y: y - (covered ? 0.5 : 4) });
      g.rngState = seed;
      S.step(g, DT);
      if (g.events.includes('catch')) tally.catch++;
      else if (g.events.includes('int')) tally.int++;
      else if (g.events.includes('incomplete')) tally.incomplete++;
    }
    return tally;
  };

  const open = outcomes(43, false), short = outcomes(12, true), deep = outcomes(43, true);
  assert.ok(open.catch > 435 && open.int === 0);
  assert.ok(short.catch < open.catch && short.int > 0);
  assert.ok(deep.catch < short.catch && deep.catch > 230);
  assert.ok(deep.int > short.int + 20 && deep.int < 113);
  assert.ok(deep.incomplete > open.incomplete);
});

test('human RB: steering toward open space gains yards on average', () => {
  const gains = [];
  for (let i = 0; i < 60; i++) {
    const g = S.createGame({ humans: [true, true], seed: 7000 + i * 13 });
    S.input(g, 0, { t: 'pick', play: 'run' });
    S.input(g, 1, { t: 'pick', play: ['man', 'zone', 'blitz'][i % 3] });
    until(g, (x) => x.phase === 'live');
    const start = g.ballOn;
    let k = 0;
    while (g.phase === 'live') {
      if (g.ball.holder === 'RB' && k++ % 3 === 0) {
        // like a thumb on the screen: aim 8 yards ahead at the widest lane
        const rb = P(g, 'RB');
        let best = null;
        for (let a = -60; a <= 60; a += 15) {
          const r = a * Math.PI / 180, dx = Math.cos(r), dy = Math.sin(r);
          let lane = Infinity;
          for (const d of defs(g)) {
            const px = d.x - rb.x, py = d.y - rb.y;
            const u = Math.max(0, Math.min(8, px * dx + py * dy));
            lane = Math.min(lane, Math.hypot(px - u * dx, py - u * dy));
          }
          const ey = rb.y + dy * 8;
          const score = Math.min(lane, 6) + dx * 1.5 - (ey < 2 || ey > 51 ? 5 : 0);
          if (!best || score > best.score) best = { score, dx, dy };
        }
        S.input(g, 0, { t: 'move', x: rb.x + best.dx * 8, y: rb.y + best.dy * 8 });
        const near = Math.min(...defs(g).map((d) => Math.hypot(d.x - rb.x, d.y - rb.y)));
        if (near < 2) S.input(g, 0, { t: 'juke' });
      }
      S.step(g, DT);
    }
    gains.push(gainOf(g, start, S.snapshot(g).events));
  }
  const avg = gains.reduce((a, b) => a + b, 0) / gains.length;
  const positive = gains.filter((x) => x > 0).length / gains.length;
  assert.ok(avg >= 2.5, 'average gain ' + avg.toFixed(2));
  assert.ok(positive >= 0.6, 'share of positive runs ' + positive.toFixed(2));
  // but the defense still stops most runs short of a touchdown
  assert.ok(gains.filter((x) => x >= 75 - 1).length / gains.length < 0.4, 'not a TD every time');
});

test('running behind the called blocks gains yards against all three defensive calls', () => {
  for (const defense of ['man', 'zone', 'blitz']) {
    const gains = [];
    for (let seed = 1; seed <= 64; seed++) {
      const g = S.createGame({ humans: [true, true], seed });
      S.input(g, 0, { t: 'pick', play: 'run' });
      S.input(g, 1, { t: 'pick', play: defense });
      until(g, (x) => x.phase === 'live');
      const rb = P(g, 'RB'), start = g.ballOn;
      while (g.phase === 'live') {
        if (g.ball.holder === 'RB') S.input(g, 0, { t: 'move', x: rb.x + 15, y: g.runHoleY });
        S.step(g, DT);
      }
      gains.push(gainOf(g, start, S.snapshot(g).events));
    }
    assert.ok(gains.filter((gain) => gain > 0).length >= 45, `${defense} allows consistent gains in the called lane`);
    assert.ok(gains.some((gain) => gain < 4), `${defense} can stop the called lane short of four yards`);
    const mean = gains.reduce((sum, gain) => sum + gain, 0) / gains.length;
    assert.ok(mean >= 2.25 && mean <= 6.5, `${defense} allowed ${mean.toFixed(2)} yards per run`);
  }
});

test('an early run fit can stop a handoff for a loss', () => {
  const g = S.createGame({ seed: 42 });
  S.input(g, 0, { t: 'pick', play: 'dive' });
  S.input(g, 1, { t: 'pick', play: 'fire' });
  until(g, (x) => x.phase === 'live');
  until(g, (x) => x.phase !== 'live');
  assert.equal(g.handedOff, true);
  assert.ok(g.events.includes('tackle'));
  assert.ok(gainOf(g, g.ballOn, g.events) < 0);
});

test('each run has a favorable defensive matchup', () => {
  const cases = [
    ['run', 'fire', 'zero', 6],
    ['dive', 'quarters', 'fire', 2],
    ['sweep', 'quarters', 'edge', 7]
  ];
  function meanGain(play, defense) {
    const gains = [];
    for (let seed = 1; seed <= 48; seed++) {
      const g = S.createGame({ seed });
      S.input(g, 0, { t: 'pick', play });
      S.input(g, 1, { t: 'pick', play: defense });
      until(g, (x) => x.phase === 'live');
      until(g, (x) => x.phase !== 'live');
      gains.push(gainOf(g, g.ballOn, g.events));
    }
    return gains.reduce((a, b) => a + b, 0) / gains.length;
  }
  for (const [play, favorable, tough, minimum] of cases) {
    const gain = meanGain(play, favorable);
    assert.ok(gain >= minimum, `${play} should be useful against ${favorable}: ${gain}`);
    assert.ok(gain - meanGain(play, tough) >= 2, `${play} should have a better matchup against ${favorable} than ${tough}`);
  }
});

test('a third straight defensive call gives runners a chance to break a longer gain', () => {
  function runAfterPasses(seed, secondCall) {
    const g = S.createGame({ seed });
    for (const defense of ['blitz', secondCall]) {
      S.input(g, 0, { t: 'pick', play: 'slant' });
      S.input(g, 1, { t: 'pick', play: defense });
      until(g, (x) => x.phase === 'live');
      const qb = P(g, 'QB');
      S.input(g, 0, { t: 'throw', x: qb.x - 25, y: 0 });
      until(g, (x) => x.phase === 'playcall');
      assert.ok(g.events.includes('incomplete'));
      S.snapshot(g);
    }
    S.input(g, 0, { t: 'pick', play: 'run' });
    S.input(g, 1, { t: 'pick', play: 'blitz' });
    const beforeSnap = S.snapshot(g);
    assert.equal(beforeSnap.defPlay, null);
    assert.deepEqual(beforeSnap.lastDefense, { play: secondCall, streak: secondCall === 'blitz' ? 2 : 1 });
    until(g, (x) => x.phase === 'live');
    assert.deepEqual(S.snapshot(g).lastDefense, { play: 'blitz', streak: secondCall === 'blitz' ? 3 : 1 });
    until(g, (x) => x.phase !== 'live');
    return gainOf(g, g.ballOn, g.events);
  }

  let repeatedLong = 0, variedLong = 0, repeatedShort = 0;
  for (let seed = 1; seed <= 48; seed++) {
    const repeated = runAfterPasses(seed, 'blitz');
    const varied = runAfterPasses(seed, 'man');
    if (repeated >= 10) repeatedLong++;
    if (varied >= 10) variedLong++;
    if (repeated < 4) repeatedShort++;
  }
  assert.ok(repeatedLong >= variedLong + 8, `repeated blitzes yielded ${repeatedLong} long runs vs ${variedLong} after mixing calls`);
  assert.ok(repeatedShort > 0, 'the repeated call can still stop a run early');
});

test('human defender: running onto the carrier makes the tackle', () => {
  let n = 0, tackles = 0, byUser = 0, tds = 0;
  for (let i = 0; i < 60; i++) {
    const g = S.createGame({ humans: [false, true], seed: 300 + i * 7 });
    g.picks[0] = 'run'; // CPU offense: force the run for a controlled scenario
    S.input(g, 1, { t: 'pick', play: ['zone', 'man'][i % 2] });
    until(g, (x) => x.phase === 'live');
    S.input(g, 1, { t: 'select', id: i % 3 === 0 ? 'CB1' : 'LB' });
    let last = null;
    while (g.phase === 'live') {
      const c = g.ball.state === 'held' ? P(g, g.ball.holder) : null;
      const me = P(g, g.userDefenderId);
      if (c && c.id === 'RB') {
        const T = Math.min(0.6, Math.hypot(c.x - me.x, c.y - me.y) / 7);
        S.input(g, 1, { t: 'move', x: c.x + c.vx * T, y: c.y + c.vy * T });
        last = c;
      }
      S.step(g, DT);
    }
    const ev = S.snapshot(g).events;
    n++;
    if (ev.includes('td')) tds++;
    if (ev.includes('tackle') && last) {
      tackles++;
      const me = P(g, g.userDefenderId);
      if (Math.hypot(me.x - last.x, me.y - last.y) < 0.95) byUser++;
    }
  }
  assert.ok(tackles / n >= 0.85, `runs end in tackles (${tackles}/${n})`);
  assert.ok(tds / n <= 0.05, `defense rarely gives up a TD on a run (${tds}/${n})`);
  assert.ok(byUser / tackles >= 0.25, `the human defender makes a fair share of the tackles (${byUser}/${tackles})`);
});

test('human defender: contact with a non-juking carrier is always a tackle', () => {
  // human offense RB runs straight upfield; human defender S1 steers straight at him
  let checked = 0;
  for (let i = 0; i < 20; i++) {
    const g = S.createGame({ humans: [true, true], seed: 90 + i });
    S.input(g, 0, { t: 'pick', play: 'run' });
    S.input(g, 1, { t: 'pick', play: 'zone' });
    until(g, (x) => x.phase === 'live');
    while (g.phase === 'live') {
      const c = g.ball.state === 'held' ? P(g, g.ball.holder) : null;
      if (c && c.id === 'RB') S.input(g, 1, { t: 'move', x: c.x, y: c.y });
      S.step(g, DT);
      if (g.phase === 'live' && c && c.id === 'RB' && c.jukeT <= 0) {
        for (const d of defs(g)) assert.ok(Math.hypot(d.x - c.x, d.y - c.y) >= 0.9, 'defender in contact but no tackle');
        checked++;
      }
    }
  }
  assert.ok(checked > 50);
});

test('human QB: the blitz leaves time for a hot throw, and more when dropping back', () => {
  for (const drop of [false, true]) {
    let minBlitz = Infinity, maxBlitz = 0, minMan = Infinity;
    for (const defense of ['blitz', 'man']) {
      for (let i = 0; i < 10; i++) {
        const g = S.createGame({ humans: [true, true], seed: 40 + i });
        S.input(g, 0, { t: 'pick', play: 'slant' });
        S.input(g, 1, { t: 'pick', play: defense });
        until(g, (x) => x.phase === 'live');
        if (drop) S.input(g, 0, { t: 'move', x: 10 + g.ballOn - 9, y: 26.65 });
        until(g, (x) => x.phase !== 'live');
        assert.ok(g.events.includes('sack'));
        if (defense === 'blitz') {
          minBlitz = Math.min(minBlitz, g.liveT);
          maxBlitz = Math.max(maxBlitz, g.liveT);
        } else {
          minMan = Math.min(minMan, g.liveT);
        }
      }
    }
    assert.ok(minBlitz >= (drop ? 2.25 : 1.5), `QB sacked after only ${minBlitz.toFixed(2)}s`);
    assert.ok(maxBlitz < minMan, 'blitz should still bring pressure sooner than man coverage');
  }
});

test('the QB glides to a stop and passes hang in the air', () => {
  const g = S.createGame({ humans: [true, true], seed: 40 });
  S.input(g, 0, { t: 'pick', play: 'slant' });
  S.input(g, 1, { t: 'pick', play: 'zone' });
  until(g, (x) => x.phase === 'live');
  const qb = P(g, 'QB');
  S.input(g, 0, { t: 'move', x: qb.x - 10, y: qb.y });
  for (let i = 0; i < 10; i++) S.step(g, DT);
  S.input(g, 0, { t: 'stop' });
  const x = qb.x;
  S.step(g, DT);
  assert.ok(qb.vx < -4.8, 'the first braking step retains most of the QB momentum');
  for (let i = 0; i < 10; i++) S.step(g, DT);
  assert.ok(Math.abs(qb.vx) < 0.01 && x - qb.x > 0.65, 'the QB settles after a short glide');

  // Throw from a stationary QB so the peak and range are easy to measure.
  const releaseX = qb.x;
  S.input(g, 0, { t: 'throw', x: releaseX + 23, y: qb.y });
  for (let i = 0; i < 15; i++) S.step(g, DT);
  assert.equal(g.ball.state, 'air');
  assert.ok(Math.abs(g.ball.x - (releaseX + 11.5)) < 0.1, 'the pass is halfway to the target after 0.5s');
  assert.ok(g.ball.z > 5, 'the pass uses a higher arc');
  assert.ok(Math.abs(g.ball.z - S.passHeight(23, 0.5)) < 0.01, 'the preview follows the live ball arc');
});

test('analog movement sets a fraction of top speed and clamps the input', () => {
  const g = S.createGame({ humans: [true, true], seed: 40 });
  S.input(g, 0, { t: 'pick', play: 'slant' });
  S.input(g, 1, { t: 'pick', play: 'zone' });
  until(g, (x) => x.phase === 'live');
  const qb = P(g, 'QB');
  const target = { t: 'move', x: qb.x - 15, y: qb.y };
  for (const [speed, expected] of [[0.5, -2.8], [2, -5.6], [-1, 0], [undefined, -5.6]]) {
    S.input(g, 0, { ...target, speed });
    for (let i = 0; i < 10; i++) S.step(g, DT);
    assert.ok(Math.abs(qb.vx - expected) < 0.01);
  }
});

test('no run call guarantees four yards against any defense', () => {
  const runs = ['run', 'dive', 'sweep'];
  for (const play of runs) {
    for (const defense of S.DEFENSE_PLAYS.map((d) => d.id)) {
      let short = 0, stuffed = 0, n = 0;
      for (let seed = 1; seed <= 64; seed++) {
        const g = S.createGame({ humans: [true, true], seed });
        S.input(g, 0, { t: 'pick', play });
        S.input(g, 1, { t: 'pick', play: defense });
        until(g, (x) => x.phase === 'live');
        const start = g.ballOn, stuff = g.stuffId;
        until(g, (x) => x.phase !== 'live');
        const gain = gainOf(g, start, S.snapshot(g).events);
        n++;
        if (gain < 4) short++;
        if (stuff && gain <= 2) stuffed++;
      }
      assert.ok(short > 0, `${play} vs ${defense} never gets stopped short of four yards (0/${n})`);
      assert.ok(stuffed > 0, `${play} vs ${defense} is never stuffed at the line`);
    }
  }
});

test('a gap-shooting defender ends the run near the line, and the call is rolled each snap', () => {
  const seen = new Set();
  let stuffs = 0, n = 0;
  for (let seed = 1; seed <= 96; seed++) {
    const g = S.createGame({ humans: [true, true], seed });
    S.input(g, 0, { t: 'pick', play: 'run' });
    S.input(g, 1, { t: 'pick', play: 'man' });
    until(g, (x) => x.phase === 'live');
    const start = g.ballOn;
    if (g.stuffId) { seen.add(g.stuffId); stuffs++; }
    until(g, (x) => x.phase !== 'live');
    if (g.stuffId) assert.ok(gainOf(g, start, S.snapshot(g).events) <= 3, 'a stuffed run stays short');
    n++;
  }
  assert.ok(stuffs / n > 0.08 && stuffs / n < 0.45, `stuff rate ${stuffs}/${n}`);
});

test('dive: a defender who lunges reaches the carrier from farther away and a miss leaves him down', () => {
  const g = S.createGame({ humans: [true, true], seed: 7 });
  S.input(g, 0, { t: 'pick', play: 'dive' });
  S.input(g, 1, { t: 'pick', play: 'zone' });
  until(g, (x) => x.phase === 'live');
  until(g, (x) => x.handedOff);
  const me = P(g, g.userDefenderId), rb = P(g, 'RB');
  S.input(g, 0, { t: 'move', x: 80, y: rb.y });
  S.input(g, 1, { t: 'dive' });
  assert.ok(me.diveT > 0, 'dive starts');
  assert.ok(S.snapshot(g).players.find((p) => p.id === me.id).diving);
  const cd = me.diveCd;
  S.input(g, 1, { t: 'dive' });
  assert.equal(me.diveCd, cd, 'cannot dive again while one is active');
  // no one can lunge from the offense side, or while no one has the ball
  const g2 = S.createGame({ humans: [true, true], seed: 7 });
  S.input(g2, 0, { t: 'pick', play: 'slant' }); S.input(g2, 1, { t: 'pick', play: 'zone' });
  until(g2, (x) => x.phase === 'live');
  S.input(g2, 0, { t: 'dive' });
  assert.equal(P(g2, g2.userDefenderId).diveT, 0, 'offense input does not dive the defender');
  // after the lunge ends without a tackle he is on the ground
  for (let i = 0; i < 20 && g.phase === 'live' && me.diveT > 0; i++) S.step(g, DT);
  if (g.phase === 'live') {
    assert.ok(me.diveRecT > 0, 'a missed dive leaves the defender recovering');
    assert.ok(S.snapshot(g).players.find((p) => p.id === me.id).down);
  }
});

test('dive: a juking carrier cannot be tackled by a lunge', () => {
  const g = S.createGame({ humans: [true, true], seed: 11 });
  S.input(g, 0, { t: 'pick', play: 'dive' });
  S.input(g, 1, { t: 'pick', play: 'zone' });
  until(g, (x) => x.phase === 'live');
  until(g, (x) => x.handedOff);
  const rb = P(g, 'RB'), me = P(g, g.userDefenderId);
  rb.jukeT = 0.4; rb.jukeCd = 2;
  me.x = rb.x + 1.5; me.y = rb.y; me.vx = me.vy = 0;
  S.input(g, 1, { t: 'dive' });
  S.step(g, DT);
  assert.equal(g.phase, 'live', 'a dive at a juking runner misses');
});

test('jump: only works while the ball is in the air and makes the catch harder to complete', () => {
  const g = S.createGame({ humans: [true, true], seed: 21 });
  S.input(g, 0, { t: 'pick', play: 'slant' });
  S.input(g, 1, { t: 'pick', play: 'zone' });
  until(g, (x) => x.phase === 'live');
  const me = P(g, g.userDefenderId);
  S.input(g, 1, { t: 'jump' });
  assert.equal(me.jumpT, 0, 'cannot jump before the ball is thrown');
  S.input(g, 0, { t: 'throw', x: 50, y: 20 });
  S.input(g, 1, { t: 'jump' });
  assert.ok(me.jumpT > 0);
  assert.ok(S.snapshot(g).players.find((p) => p.id === me.id).jumping);

  // a receiver at the catch point with a defender a step and a half away
  function completions(jump) {
    let caught = 0;
    for (let i = 0; i < 300; i++) {
      const h = S.createGame({ humans: [true, true], seed: 500 + i });
      S.input(h, 0, { t: 'pick', play: 'slant' }); S.input(h, 1, { t: 'pick', play: 'zone' });
      until(h, (x) => x.phase === 'live');
      S.input(h, 0, { t: 'throw', x: 50, y: 20 });
      const d = P(h, h.userDefenderId), wr = P(h, 'WR1');
      for (let k = 0; k < 400 && h.phase === 'live'; k++) {
        for (const q of [d, wr]) { q.vx = q.vy = 0; }
        d.x = 51.5; d.y = 20; wr.x = 50; wr.y = 20;
        // leap as the ball arrives: the jump only lasts half a second
        if (jump && h.ball.state === 'air' && h.ball.airT >= h.ball.dur - 0.3 && !d.jumpT && !d.jumpCd) S.input(h, 1, { t: 'jump' });
        S.step(h, DT);
      }
      if (S.snapshot(h).events.includes('catch')) caught++;
    }
    return caught / 300;
  }
  const without = completions(false), with_ = completions(true);
  assert.ok(without - with_ >= 0.08, `jumping lowers completions: ${without.toFixed(2)} without vs ${with_.toFixed(2)} with`);
});

test('auto-switch: the human defender hands off to the teammate who reaches the throw first', () => {
  let switched = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const g = S.createGame({ humans: [true, true], seed });
    S.input(g, 0, { t: 'pick', play: 'slant' });
    S.input(g, 1, { t: 'pick', play: 'zone' });
    until(g, (x) => x.phase === 'live');
    const before = g.userDefenderId;
    S.input(g, 0, { t: 'throw', x: 40, y: P(g, 'WR2').y });
    assert.equal(g.userDefenderId, before, 'the throw itself does not change the defender');
    S.step(g, DT);
    const spot = { x: g.ball.tx, y: g.ball.ty };
    const me = P(g, g.userDefenderId);
    for (const d of defs(g)) {
      if (d === me || d.id === 'DL1' || d.id === 'DL2') continue;
      assert.ok(Math.hypot(me.x - spot.x, me.y - spot.y) / S.playerSpeed(me.id) <=
        Math.hypot(d.x - spot.x, d.y - spot.y) / S.playerSpeed(d.id) + 0.36 + 1e-6, 'control sits with the closest defender');
    }
    if (g.userDefenderId !== before) switched++;
  }
  assert.ok(switched > 0, 'the defender switches at least once');
});

test('the CPU defense calls the new Prevent and Corner Blitz', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 1500; seed++) {
    const g = S.createGame({ humans: [true, false], seed });
    seen.add(g.picks[1]);
  }
  assert.ok(seen.has('cbblitz'), 'CPU calls Corner Blitz');
  assert.ok(seen.has('prevent'), 'CPU calls Prevent');
});

test('a runner in the open field is not whistled dead at the 12-second cutoff', () => {
  // these seeds used to end "Gain of 70, Whistle" with the runner on the opponent's 5-10 yard line
  const defenses = ['man', 'zone', 'quarters', 'blitz'];
  let longRuns = 0;
  for (const seed of [35, 52, 68, 71, 87, 95, 98, 100, 110]) {
    const g = S.createGame({ humans: [false, false], seed });
    g.picks[0] = 'slant';
    g.picks[1] = defenses[seed % 4];
    until(g, (x) => x.phase === 'live');
    until(g, (x) => x.phase !== 'live');
    assert.ok(!/Whistle/.test(g.sub), `seed ${seed}: ${g.message} / ${g.sub}`);
    if (g.liveT > 12) longRuns++;
  }
  assert.ok(longRuns > 0, 'the scenario still has plays that run past 12 seconds');
});

test('a stalled play is still whistled dead at the cutoff', () => {
  const g = S.createGame({ humans: [true, true], seed: 3 });
  S.input(g, 0, { t: 'pick', play: 'run' });
  S.input(g, 1, { t: 'pick', play: 'zone' });
  until(g, (x) => x.phase === 'live');
  until(g, (x) => x.handedOff);
  const rb = P(g, 'RB');
  for (let i = 0; i < 20000 && g.phase === 'live'; i++) {
    // a carrier standing still with the defense held off
    for (const d of defs(g)) { d.x = 5; d.y = 5; d.vx = d.vy = 0; d.hasTarget = true; d.tx = 5; d.ty = 5; }
    rb.vx = rb.vy = 0; rb.x = 40; rb.y = 26; rb.hasTarget = true; rb.tx = 40; rb.ty = 26;
    S.step(g, DT);
  }
  assert.notEqual(g.phase, 'live');
  assert.ok(g.liveT >= 12 && g.liveT < 13, `stalled play ended at ${g.liveT}`);
});
