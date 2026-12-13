import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const page = readFileSync(new URL('../src/pages/ladder.astro', import.meta.url), 'utf8');
const script = page.match(/<script define:vars[^>]*>([\s\S]*?)<\/script>/)[1].split('const ladderReady = init();')[0];
function client() {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      innerHTML: '', style: {}, classList: { add() {}, remove() {} },
      addEventListener() {}, setAttribute() {}, querySelectorAll() { return []; },
    });
    return elements.get(id);
  };
  const ctx = vm.createContext({
    API_BASE: 'https://example.test', IMG_BASE: '', URLSearchParams,
    document: { body: {style: {}}, addEventListener() {}, querySelectorAll: () => [], querySelector: element, getElementById: element },
  });
  vm.runInContext(script, ctx);
  return { run: code => vm.runInContext(code, ctx), element, ctx };
}

test('index and payload weather agree, including legacy dry and mixed', () => {
  const c = client();
  for (const condition of ['dry', 'wet', 'snow', 'mixed']) {
    assert.equal(c.run(`matchWeather({weather: '${condition}'})`), condition);
    assert.equal(c.run(`matchWeather({weather: {condition: '${condition}'}})`), condition);
  }
  assert.equal(c.run('matchWeather({})'), 'dry');
  assert.equal(c.run('matchWeather({weather: null})'), 'dry');
  assert.equal(c.run(`weatherLabel({weather: '<img src=x onerror=alert(1)>'})`), 'Dry');
  c.run(`allMatches = [
    {weather: 'dry', source: 'offline'}, {weather: 'wet', source: 'online'},
    {weather: 'snow', source: 'offline'}, {weather: 'mixed', source: 'online'}
  ]; activeWeather = 'wet';`);
  assert.equal(c.run('getFiltered().length'), 1);
  c.run(`activeSrc = 'offline';`);
  assert.equal(c.run('getFiltered().length'), 0);
  c.run(`activeWeather = 'all';`);
  assert.equal(c.run('getFiltered().length'), 2);
});

test('profile ranks derive from current career points even with stale rank fields', () => {
  const c = client();
  for (const [score, name] of [[0, 'Rookie Driver'], [49, 'Rookie Driver'], [50, 'Street Newbie'], [3200, 'Pro Racer'], [40000, 'Q3Rally Icon']]) {
    const html = c.run(`buildProfileHTML({playerScore:${score}, currentRank:0, rankName:'stale'})`);
    assert.ok(html.includes(`<span class="pc-rank-name">${name}</span>`));
    assert.ok(html.includes(`SCORE ${score}</span>`));
    assert.ok(!html.includes('stale'));
  }
  assert.ok(c.run(`buildProfileHTML({careerStats: {playerScore: 3200}, currentRank: 0})`).includes('Pro Racer'));
});

test('newest score supersedes historical peak and players are grouped by UUID', () => {
  const c = client();
  c.run(`allMatches = [
    {startTime: '2026-10-21T10:00:00Z', players:[{name:'New name',playerId:'a', playerScore:49}]},
    {startTime: '2026-10-20T10:00:00Z', players:[{name:'Old name',playerId:'a', playerScore:150}]}
  ];`);
  assert.equal(c.run('buildPlayerStats().length'), 1);
  assert.equal(c.run('buildPlayerStats()[0].playerScore'), 49);
  assert.equal(c.run('buildPlayerStats()[0].name'), 'New name');
});

test('weather renders in recent activity and full match details', async () => {
  const c = client();
  c.run(`allMatches = [{matchId:'wet-match', weather:'wet', players:[]}]; renderActivity();`);
  assert.ok(c.element('activity-feed').innerHTML.includes('Weather: Wet'));
  c.ctx.fetch = async () => ({ok: true, json: async () => ({weather:{condition:'snow'}, players:[]})});
  await c.run(`openMatch('snow-match')`);
  assert.ok(c.element('match-content').innerHTML.includes('Weather: Snow'));
});

test('direct links resolve tab aliases, existing Ghost bookmarks and safe detail URLs', () => {
  const c = client();
  assert.equal(c.run("readLadderLink('', '#ghosts').tab"), 'ghosts');
  assert.equal(c.run("readLadderLink('?tab=matches', '').tab"), 'activity');
  assert.equal(c.run("readLadderLink('?tab=players', '').tab"), 'rankings');
  assert.equal(c.run("readLadderLink('?player=Rally%20Driver', '').player"), 'Rally Driver');
  assert.equal(c.run("readLadderLink('?match=abc-123', '').match"), 'abc-123');
  assert.equal(c.run("readLadderLink('?match=..', '').match"), null);
  assert.equal(c.run("detailLink('player', 'Rally & Dirt')"), '?player=Rally%20%26%20Dirt');
});

test('live flat profile fields retain mode totals, awards and last recorded match', () => {
  const c = client();
  const html = c.run(`buildProfileHTML({
    racingWins: 3, racingCompleted: 8, racingPodiums: 5, racingTotalMs: 96500,
    ctfCaptures: 6, autoballGoals: 9, excellentAwards: 12, lastIngestedMatchId: 'live-1',
    career: { fuelUsed: 2 }, modeStats: { GT_RACING: { wins: 4 } },
  })`);
  assert.match(html, /Racing[\s\S]*?Wins<\/div><div class="pc-ms-val">4/);
  assert.match(html, /Played<\/div><div class="pc-ms-val">8/);
  for (const value of ['Podiums', 'Total time', 'Captures', 'Goals', 'Excellent', '?match=live-1']) {
    assert.ok(html.includes(value), value);
  }
});

test('match details retain finish order, legacy times, and objective statistics', async () => {
  const c = client();
  c.ctx.fetch = async () => ({ok: true, json: async () => ({
    mode: 'GT_RACING', server: {name: 'Dedicated server'},
    players: [{name: 'First across the line', position: 1, totalRaceMs: 188000, bestLapMs: 93000},
      {name: 'Fastest lap', position: 2, totalRaceMs: 201000, bestLapMs: 89000}],
  })});
  await c.run("openMatch('racing-1')");
  let html = c.element('match-content').innerHTML;
  assert.match(html, /Best lap/);
  assert.match(html, /Total time/);
  assert.match(html, /Dedicated server/);
  assert.ok(html.indexOf('First across the line') < html.indexOf('Fastest lap'));
  c.ctx.fetch = async () => ({ok: true, json: async () => ({
    mode: 'GT_AUTOBALL', players: [{name: 'Driver', autoballGoals: 3, autoballAssists: 0}],
  })});
  await c.run("openMatch('autoball-1')");
  html = c.element('match-content').innerHTML;
  assert.match(html, /<th>Goals<\/th><th>Assists<\/th>/);
  assert.match(html, /<td>3<\/td><td>0<\/td>/);
});


test('unknown sentinels do not become game modes, matches remain in history', () => {
  const c = client();
  for (const raw of ['GT_UNKNOWN', 'unknown', '__unknown__', '  ']) {
    assert.equal(c.run(`canonMode(${JSON.stringify(raw)})`), null);
  }
  assert.equal(c.run("canonMode('GT_AUTOBALL')"), 'GT_AUTOBALL');
  assert.equal(c.run("modeLabel('GT_AUTOBALL')"), 'Autoball');
  assert.equal(c.run("modeLabel('GT_GHOST')"), 'Ghost Race');
  c.run("allMatches = [{matchId:'old-unknown',mode:'GT_UNKNOWN',players:[]}]; renderActivity(); updateHeader();");
  assert.ok(c.element('activity-feed').innerHTML.includes('Unclassified'));
  assert.equal(c.element('hs-modes').textContent, '0');
  assert.equal(c.element('hs-matches').textContent, '1');
});


test('mapshot shows only available map and match data, with safe text', () => {
  const c = client();
  c.run(`levelshotManifest = {q3r_sundown: 'jpg'};
    mapMeta = {q3r_sundown: '<Sundown>'};
    allMatches = [
      {map:'Q3R_Sundown',mode:'GT_RACING',weather:'wet', startTime:'2026-10-20T12:00:00Z', players:[{playerId:'a',name:'Player'}, {name:'Bot',isBot:true}]},
      {map:'q3r_sundown',mode:'GT_UNKNOWN',weather:'snow',startTime:'2026-10-21T12:00:00Z',players:[{playerId:'a',name:'Renamed player'}]},
      {map:'other',mode:'GT_CTF',players:[{name:'Other'}]}
    ];`);
  const html = c.run("mapshotHTML('q3r_sundown')");
  assert.ok(html.includes('&lt;Sundown&gt;'));
  assert.ok(!html.includes('<Sundown>'));
  assert.ok(html.includes('<dt>Recorded matches</dt><dd>2</dd>'));
  assert.ok(html.includes('<dt>Recorded human players</dt><dd>1</dd>'));
  assert.ok(html.includes('<dt>Recorded modes</dt><dd>Racing</dd>'));
  assert.ok(html.includes('Snow, Wet'));
  assert.ok(!html.includes('Author'));
  assert.equal(c.run("mapshotHTML('missing')"), '');
});

test('both map previews open a native dialog; missing and broken images have no trigger', () => {
  const c = client();
  c.run("levelshotManifest = {q3r_sundown:'jpg'};");
  const dialog = c.element('mapshot-dialog');
  dialog.showModal = () => { dialog.open = true; };
  for (const id of ['map-levelshot','gh-levelshot']) {
    const handlers = {};
    const image = { addEventListener: (event, handler) => { handlers[event] = handler; } };
    const button = { addEventListener: (event, handler) => { handlers[event] = handler; }, querySelector: () => image };
    const container = c.element(id);
    container.querySelector = () => button;
    c.run(`renderMapshot('${id}', 'q3r_sundown')`);
    assert.ok(container.innerHTML.includes('type="button"'));
    assert.ok(container.innerHTML.includes('Enlarge map preview'));
    handlers.click();
    assert.equal(dialog.open, true);
    assert.ok(c.element('mapshot-content').innerHTML.includes('q3r_sundown.jpg'));
    handlers.error();
    assert.equal(button.hidden, true);
    c.run(`renderMapshot('${id}', 'missing')`);
    assert.equal(container.innerHTML, '');
  }
});
