// Močiar (#200): piata plocha, kam sa dá dostať len loďkou cez okraj jazierka s bójkami. Mapa (voda, trstina, stromy –
// žiadna súš na vystúpenie), preplávanie tam a späť s celou posádkou, sadenie vodných kvetov mŕtveho ramena z loďky,
// odchod z hry v Močiari (hráč aj prázdna loďka sa vrátia), zima (Močiar je nedostupný), uloženie a migrácia v15 → v16.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import WebSocket from 'ws';
import * as D from '../src/shared/data.ts';
import type { SpeciesId } from '../src/shared/data.ts';
import * as Obj from '../src/shared/objects.ts';
import type { PlayerSave, SaveFile } from '../src/shared/save.ts';
import * as W3 from '../src/shared/world3d.ts';
import * as E from '../src/server/engine.ts';
import * as Econ from '../src/server/economy.ts';
import * as Events from '../src/server/events.ts';
import * as Actions from '../src/server/actions.ts';
import * as Areas from '../src/server/areas.ts';
import * as Dielna from '../src/server/dielna.ts';
import * as Dock from '../src/server/dock.ts';
import * as Ice from '../src/server/ice.ts';
import * as I from '../src/server/items.ts';
import type { GameWorld, Msg } from '../src/server/game.ts';
import type { Presence } from '../src/server/world.ts';
import * as MapCore from '../src/debug/tabs/map-core.ts';
import { SAVE_V15 } from './save-v15.fixture.ts';
import { SAVE_V16 } from './save-v16.fixture.ts';
import { must, parseMsg, partial, portOf, readJson, rethrow, testWorld } from './helpers.ts';

const K = D.DOCK, TPD = D.TICKS_PER_DAY, MW = D.MOCIAR_W, MH = D.MOCIAR_H;
const ON_DOCK = { x: (K.tiles[0]?.x ?? 0) + 0.5, y: (K.tiles[0]?.y ?? 0) + 0.5 };
const GATE_G = must(D.POND_EDGE[3]), GATE_M = must(D.MOCIAR_EDGE[2]); // bójky v záhrade a v Močiari
type W = GameWorld & { presence: Presence[] };
function makeWorld(tick = D.DAWN_TICK + 6): W {
  const w = testWorld({
    tick, wall: 0, daySeconds: 1200, seed: 'mociar', step: 0, seq: 0, events: [],
    weather: 'sun' as const, saves: {}, storage: {}, storageFb: {}, market: null, contracts: null, fairyNight: -1, eternal: false, scav: {}, scavSalt: 4242,
    icehouse: { built: false, ice: 0, bl: 0 }, dielna: Dielna.newDielna(), dock: Dock.newDock(), redeem: {}, up: { plots: 1 }, glacierFed: -1, plotsUsed: 0, maxRep: 0,
    tiles: D.buildMap().map(g => ({ g, s: null })), hory: Ice.loadHory(null), mociar: Areas.loadMociar(null)
  });
  w.objects = Obj.defaultLots(); Ice.applyIcehouse(w.icehouse, w.tiles, w.objects);
  Dielna.applyDielna(w.dielna, w.tiles, w.objects);
  w.dock.built = true;
  Dock.applyDock(w.dock, w.tiles);
  Econ.initEconomy(w);
  for (const key of ['ana', 'bob', 'cyril']) w.saves[key] = partial<PlayerSave>({ coins: 100, water: 1, inv: { hoe: 1, can: 1 }, fb: {}, recipes: [], seen: [], vily: 0, rep: 0, up: { can: 0, composter: 0 }, area: 'garden', ...ON_DOCK });
  const pr = (key: string, name: string): Presence => ({ key, name, area: 'garden', ...ON_DOCK, scav: null });
  return Object.assign(w, { presence: [pr('ana', 'Ana'), pr('bob', 'Bob'), pr('cyril', 'Cyril')] });
}
const SPEC: E.Spec<W, Presence, Msg> = { proposers: { ...Events.PROPOSERS, ...Actions.PROPOSERS, ...Dock.PROPOSERS }, periodic: Events.PERIODIC.concat(Dock.PERIODIC), presence: w => w.presence, onError: rethrow };
type Out = E.BatchOut<Presence, Msg>;
let seq = 0;
const act = (type: string, key: string, data?: { [field: string]: unknown } | null): E.Input => ({ type, data: Object.assign({ key }, data), id: 'm#' + (++seq), actor: key });
// Po dávke urobí to, čo server (notify): prítomnosť hráča ide za jeho uložením, keď prešiel na inú plochu (pokyn travel)
function run(w: W, ...inputs: E.Input[]): Out {
  const r = E.commitBatch(w, inputs, SPEC);
  for (const m of r.outbox) if (m.t === 'travel' && typeof m.to === 'string') { const sv = must(w.saves[m.to]); Object.assign(must(w.presence.find(p => p.key === m.to)), { area: m.area, x: sv.x, y: sv.y }); }
  return r;
}
const reason = (r: Out): string => r.rejected[0]?.reject ?? '';
const applied = (r: Out): boolean => r.applied.length > 0 && !r.rejected.length;
const save = (w: GameWorld, key: string): PlayerSave => must(w.saves[key]);
const me = (w: W, key: string): Presence => must(w.presence.find(p => p.key === key));
const travels = (r: Out): [string, string, string][] => r.outbox.flatMap((m): [string, string, string][] => (m.t === 'travel' && typeof m.to === 'string' ? [[m.to, m.from, m.area]] : []));
const textOf = (m: Msg): string => ('text' in m ? m.text : '');
function tap(w: W, key: string, x: number, y: number, item = ''): Out | { toast: string } | null {
  const r = Actions.resolveAct(w, w.presence, me(w, key), { x, y, item });
  if (!r || 'toast' in r) return r;
  return run(w, act(r.type, key, r.data));
}
const toastOf = (r: Out | { toast: string } | null): string => (r && 'toast' in r ? r.toast : '');
function move(w: W, key: string, x: number, y: number): Out {
  Object.assign(me(w, key), { x, y });
  return run(w, act('pos', key, { x, y }));
}
const board = (w: W, key: string): Out => run(w, act('board', key));
// Posádka nastúpi na móle a prepláva cez bójky do Močiara
function toMociar(w: W, ...crew: string[]): Out {
  for (const key of crew) assert.ok(applied(board(w, key)), key + ' nastúpi');
  return move(w, must(crew[0]), GATE_G.x + 0.5, GATE_G.y + 0.5);
}
const mTile = (w: W, x: number, y: number): W['mociar'][number] => must(w.mociar[y * MW + x]);
// najbližšie políčko vody v zóne zone na dosah z loďky (stred políčka do 2 blokov od veslára)
function near(w: W, key: string, zone: D.WaterZone): { x: number; y: number; i: number } {
  const p = me(w, key);
  for (let i = 0; i < w.mociar.length; i++) {
    const x = i % MW, y = Math.floor(i / MW);
    if (Math.hypot(x + 0.5 - p.x, y + 0.5 - p.y) <= 2 && !must(w.mociar[i]).s && D.waterSpot('mociar', i)?.zone === zone) return { x, y, i };
  }
  throw new Error('žiadna voda v zóne ' + zone + ' na dosah');
}

test('mapa: Močiar je veľký ako Les divov, rovnaký v každom svete, len voda, trstina a stromy – žiadna súš; na východe sú bójky', () => {
  const g = D.buildMociar();
  assert.deepStrictEqual([MW, MH, g.length], [D.LES_W, D.LES_H, D.LES_W * D.LES_H]);
  assert.deepStrictEqual(D.areaSize('mociar'), D.areaSize('les'));
  assert.deepStrictEqual(D.buildMociar(), g, 'generátor je deterministický');
  assert.deepStrictEqual(D.buildArea('mociar', 1), D.buildArea('mociar', 999), 'nezávisí od semienka sveta');
  assert.deepStrictEqual([...new Set(g)].sort(), ['reed', 'tree', 'water']);
  assert.ok(!g.some(v => D.isLand({ g: v })), 'v Močiari sa nedá na nič vystúpiť');
  assert.ok(!D.passable({ g: 'reed' }) && D.BLOCK.reed === 1);
  assert.deepStrictEqual(D.GATES.mociar, [], 'žiadny prechod pešo');
  assert.ok(!Object.keys(D.ARRIVE).some(k => k.includes('mociar')));
  const count = (v: D.Ground): number => g.filter(t => t === v).length;
  assert.ok(count('water') > g.length * 0.5, 'väčšina je voda: ' + count('water'));
  assert.ok(count('reed') > 300 && count('tree') > 100, `ostrovčeky: ${count('reed')} trstina, ${count('tree')} stromy`);
  // okraj plochy je zarastený (okrem brány s bójkami na východe)
  for (let i = 0; i < g.length; i++) {
    const x = i % MW, y = Math.floor(i / MW);
    if ((x === 0 || y === 0 || x === MW - 1 || y === MH - 1) && g[i] === 'water') assert.ok(D.MOCIAR_EDGE.some(p => p.x === x && p.y === y), `voda na okraji mimo brány: ${x},${y}`);
  }
  assert.ok(D.MOCIAR_EDGE.length >= 5 && D.MOCIAR_EDGE.every(p => p.x === MW - 1 && g[p.y * MW + p.x] === 'water'));
});

test('mapa: loďka sa z brány dostane ku každému políčku vody; mŕtve rameno má breh aj hĺbku', () => {
  const g = D.buildMociar(), tiles = g.map(v => ({ g: v })), a = D.BOAT_ARRIVE.mociar;
  assert.ok(D.boatFits(tiles, a.x, a.y, MW), 'loďka sa po príchode zmestí');
  assert.strictEqual(D.boatCross('mociar', a.x, a.y), null, 'príchod nie je na bójkach (inak by sa hneď vrátila)');
  const start = Math.floor(a.y) * MW + Math.floor(a.x), seen = new Set([start]), q = [start];
  for (let k = 0; k < q.length; k++) {
    const i = must(q[k]), x = i % MW, y = Math.floor(i / MW);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx, ny = y + dy, j = ny * MW + nx;
      if (nx < 0 || ny < 0 || nx >= MW || ny >= MH || seen.has(j) || !D.boatFits(tiles, nx + 0.5, ny + 0.5, MW)) continue;
      seen.add(j); q.push(j);
    }
  }
  assert.strictEqual(seen.size, g.filter(v => v === 'water').length, 'žiadna voda nie je odrezaná');
  const zones = g.map((v, i) => D.waterSpot('mociar', i));
  assert.ok(zones.every((z, i) => (g[i] === 'water') === !!z && (!z || z.body === 'rameno')));
  const shore = zones.filter(z => z?.zone === 'shore').length, deep = zones.filter(z => z?.zone === 'deep').length;
  assert.ok(shore > 200 && deep > 400, `breh ${shore}, hĺbka ${deep}`);
  assert.strictEqual(D.waterBodyOf('mociar'), 'rameno');
  // druhy mŕtveho ramena sa už dajú zasadiť – nápoveda v herbári povie kde; potok ešte nie je
  for (const sp of ['kotvica', 'leknovec'] as const) {
    const aq = must(D.SPECIES[sp].aqua);
    assert.deepStrictEqual(aq.in, ['rameno']);
    assert.ok(D.aquaReachable(aq));
    assert.match(D.aquaHint(aq), /v mŕtvom ramene v Močiari\.$/);
  }
  assert.match(D.aquaHint(must(D.SPECIES.riecna.aqua)), /Kam sa k nim dostaneš\?$/);
});

test('bójky: okraj jazierka v záhrade vedie do Močiara a východný okraj Močiara späť; príchody sú na vode vedľa bójok', () => {
  const garden = D.buildMap().map(g => ({ g }));
  for (const p of D.POND_EDGE) assert.strictEqual(D.boatCross('garden', p.x + 0.5, p.y + 0.5), 'mociar');
  for (const p of D.MOCIAR_EDGE) assert.strictEqual(D.boatCross('mociar', p.x + 0.5, p.y + 0.5), 'garden');
  assert.strictEqual(D.boatCross('garden', 1.5, GATE_G.y + 0.5), null, 'vedľa bójok ešte nie');
  assert.strictEqual(D.boatCross('garden', K.moor.x, K.moor.y), null);
  assert.strictEqual(D.boatCross('mociar', MW - 1.5, GATE_M.y + 0.5), null);
  assert.strictEqual(D.boatCross('mociar', 0.5, GATE_M.y + 0.5), null, 'západný okraj Močiara nikam nevedie');
  const a = D.BOAT_ARRIVE.garden;
  assert.ok(D.boatFits(garden, a.x, a.y) && D.boatCross('garden', a.x, a.y) === null);
  assert.ok(Math.abs(a.x - 1.6) < 1e-9 && D.POND_EDGE.some(p => p.y === Math.floor(a.y)), 'pri bójkach jazierka');
  // každé políčko bójok je pre loďku dosiahnuteľné (celá loďka na vode)
  for (const p of D.POND_EDGE.slice(1, -1)) assert.ok(D.boatFits(garden, p.x + 0.5, p.y + 0.5), `bójka záhrady ${p.y}`);
  const mociar = D.buildMociar().map(g => ({ g }));
  for (const p of D.MOCIAR_EDGE.slice(1, -1)) assert.ok(D.boatFits(mociar, p.x + 0.5, p.y + 0.5, MW), `bójka Močiara ${p.y}`);
});

test('preplávanie: veslár vpláva na bójky a loďka s oboma je v Močiari; rovnako späť do záhrady', () => {
  const w = makeWorld();
  const r = toMociar(w, 'ana', 'bob'), a = D.BOAT_ARRIVE.mociar;
  assert.ok(applied(r), reason(r));
  assert.deepStrictEqual(travels(r), [['ana', 'garden', 'mociar'], ['bob', 'garden', 'mociar']]);
  assert.deepStrictEqual([w.dock.area, w.dock.boat, w.dock.seats], ['mociar', { x: a.x, y: a.y, a: a.a }, ['ana', 'bob']]);
  for (const key of ['ana', 'bob']) assert.deepStrictEqual([save(w, key).area, save(w, key).x, save(w, key).y], ['mociar', a.x, a.y], key);
  assert.strictEqual(save(w, 'cyril').area, 'garden', 'kto v loďke nesedel, ostal v záhrade');
  // v Močiari sa vesluje po vode, cez trstinu nie
  assert.ok(applied(move(w, 'ana', a.x - 3, a.y)));
  assert.deepStrictEqual([w.dock.boat.x, save(w, 'bob').x, save(w, 'bob').area], [a.x - 3, a.x - 3, 'mociar'], 'spolujazdec ide s loďkou');
  const reed = must(w.mociar.findIndex(t => t.g === 'reed')), was = { ...w.dock.boat };
  assert.ok(!applied(move(w, 'ana', reed % MW + 0.5, Math.floor(reed / MW) + 0.5)), 'cez trstinu nie');
  assert.deepStrictEqual(w.dock.boat, was);
  assert.ok(!applied(move(w, 'bob', a.x - 5, a.y)), 'spolujazdec nevesluje');
  // späť cez bójky na východnom okraji
  const back = move(w, 'ana', GATE_M.x + 0.5, GATE_M.y + 0.5), g = D.BOAT_ARRIVE.garden;
  assert.ok(applied(back), reason(back));
  assert.deepStrictEqual(travels(back), [['ana', 'mociar', 'garden'], ['bob', 'mociar', 'garden']]);
  assert.deepStrictEqual([w.dock.area, w.dock.boat, save(w, 'ana').area, save(w, 'bob').area, save(w, 'bob').x], ['garden', { x: g.x, y: g.y, a: g.a }, 'garden', 'garden', g.x]);
  // a v záhrade sa dá normálne vystúpiť na mólo
  assert.ok(applied(move(w, 'ana', K.moor.x, K.moor.y)));
  assert.ok(applied(tap(w, 'ana', must(K.tiles[0]).x, must(K.tiles[0]).y) as Out));
  assert.deepStrictEqual(w.dock.seats, ['bob']);
});

test('v Močiari sa nedá vystúpiť ani nastúpiť; z loďky sa sadia a zbierajú vodné kvety mŕtveho ramena', () => {
  const summer = D.DAYS_PER_SEASON * TPD + D.DAWN_TICK + 6, w = makeWorld(summer);
  toMociar(w, 'ana');
  // zakotví tam, kde má na dosah trstinu, breh aj hĺbku
  const spots = w.mociar.map((t, i) => ({ g: t.g, x: i % MW + 0.5, y: Math.floor(i / MW) + 0.5, zone: D.waterSpot('mociar', i)?.zone }));
  const berth = must(spots.find(c => c.g === 'water' && D.boatFits(w.mociar, c.x, c.y, MW) && D.boatCross('mociar', c.x, c.y) === null
    && spots.some(o => o.g !== 'water' && Math.hypot(o.x - c.x, o.y - c.y) < 2.3) && (['shore', 'deep'] as const).every(z => spots.some(o => o.zone === z && Math.hypot(o.x - c.x, o.y - c.y) <= 2))));
  assert.ok(applied(move(w, 'ana', berth.x, berth.y)));
  // ťuknutie na trstinu či strom prázdnou rukou vysvetlí, že sa tu nevystupuje; priamy vstup unboard server odmietne
  const reed = must(w.mociar.map((t, i) => ({ t, x: i % MW, y: Math.floor(i / MW) })).find(o => o.t.g !== 'water' && Math.hypot(o.x + 0.5 - me(w, 'ana').x, o.y + 0.5 - me(w, 'ana').y) < 2.3));
  assert.match(toastOf(tap(w, 'ana', reed.x, reed.y)), /V Močiari sa vystúpiť nedá.*bójky na východnom okraji/);
  assert.match(reason(run(w, act('unboard', 'ana', { x: reed.x, y: reed.y }))), /V Močiari sa vystúpiť nedá/);
  assert.deepStrictEqual([w.dock.seats, save(w, 'ana').area], [['ana'], 'mociar']);
  assert.match(toastOf(tap(w, 'ana', reed.x, reed.y, 'hoe')), /V Močiari niet suchej zeme/);
  // sadenie: kotvica (len mŕtve rameno, hĺbka) a okrasa (breh) v lete; zlá zóna dá správu
  const give = (sp: SpeciesId, n: number): void => { I.addItems(I.playerC(save(w, 'ana')), `seed_${sp}`, n, w.tick); };
  give('kotvica', 2); give('okrasa', 1); give('iskernik', 1);
  const deep = near(w, 'ana', 'deep'), shore = near(w, 'ana', 'shore');
  assert.ok(applied(tap(w, 'ana', deep.x, deep.y, 'seed_kotvica') as Out));
  assert.deepStrictEqual([mTile(w, deep.x, deep.y).s?.k, mTile(w, deep.x, deep.y).s?.p?.sp, mTile(w, deep.x, deep.y).s?.o], ['water', 'kotvica', 'ana']);
  assert.match(reason(tap(w, 'ana', shore.x, shore.y, 'seed_kotvica') as Out), /potrebuje hlbokú vodu/);
  assert.match(reason(tap(w, 'ana', shore.x, shore.y, 'seed_iskernik') as Out), /tu nevyrastie.*horskom plese/);
  // povolenie záhrady ráta aj vodu v Močiari (up.plots 1 → limit je viac než 1)
  assert.deepStrictEqual([w.plotsUsed, Econ.plotsUsedOf(w.tiles, w.hory, w.objects, w.mociar)], [1, 1]);
  assert.ok(applied(tap(w, 'ana', shore.x, shore.y, 'seed_okrasa') as Out));
  assert.deepStrictEqual([w.plotsUsed, Econ.plotsUsedOf(w.tiles, w.hory, w.objects, w.mociar)], [2, 2]);
  // ráno rastie ako v jazierku (kotvica chce slnko: na slnku 1 za deň, v tieni stromu polovicu); zrelú hráč z loďky zoberie
  const rate = D.isShade(w.mociar, deep.x, deep.y, MW) ? 0.5 : 1;
  for (let d = 1; d <= 3; d++) { // tri letné rána (štvrté by už bola jeseň)
    w.tick += TPD; run(w, { type: 'dawn', data: null, id: 'd#' + (++seq) });
    assert.strictEqual(mTile(w, deep.x, deep.y).s?.p?.prog, d * rate, 'ráno ' + d);
  }
  must(mTile(w, deep.x, deep.y).s?.p ?? undefined).prog = D.SPECIES.kotvica.days; // dorástla
  assert.ok(applied(tap(w, 'ana', deep.x, deep.y) as Out));
  assert.ok((save(w, 'ana').inv.fl_kotvica ?? 0) >= 1, 'kvety kotvice v batohu');
  assert.strictEqual(mTile(w, deep.x, deep.y).s ?? null, null, 'voda je po zbere voľná');
  assert.strictEqual(w.plotsUsed, Econ.plotsUsedOf(w.tiles, w.hory, w.objects, w.mociar));
});

test('rast v Močiari: tieň sa hľadá podľa šírky Močiara (nie záhrady) – voda pri strome je v tieni, voľná voda na slnku', () => {
  const tiles = Areas.loadMociar(null), g = tiles.map(t => t.g);
  const treeNear = (i: number): boolean => {
    const x = i % MW, y = Math.floor(i / MW);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy; if (nx >= 0 && ny >= 0 && nx < MW && ny < MH && g[ny * MW + nx] === 'tree') return true; }
    return false;
  };
  const water = g.map((v, i) => i).filter(i => g[i] === 'water');
  for (const i of water) assert.strictEqual(D.isShade(tiles, i % MW, Math.floor(i / MW), MW), treeNear(i), 'políčko ' + i);
  const shady = must(water.find(treeNear)), sunny = must(water.find(i => !treeNear(i) && Math.floor(i / MW) > D.H)); // aj riadky, ktoré záhrada nemá
  for (const i of [shady, sunny]) must(tiles[i]).s = { k: 'water', w: 1, r: 0, p: { sp: 'leknovec', prog: 0, q: 3, dry: 0 }, o: 'ana' };
  for (const i of [shady, sunny]) Events.growPlant(tiles, i, D.DAYS_PER_SEASON * TPD + D.DAWN_TICK, 1, false, MW);
  assert.deepStrictEqual([must(tiles[shady]).s?.p?.prog, must(tiles[sunny]).s?.p?.prog], [0.5, 1], 'leknovec chce slnko');
});

test('kým je loďka v Močiari, v záhrade sa do nej nenastúpi; ťuknutie na mólo povie, kde je', () => {
  const w = makeWorld();
  toMociar(w, 'ana');
  assert.match(reason(board(w, 'cyril')), /Loďka je práve v Močiari/);
  assert.match(toastOf(tap(w, 'cyril', must(K.tiles[0]).x, must(K.tiles[0]).y)), /Loďka je práve v Močiari/);
  assert.deepStrictEqual([w.dock.seats, save(w, 'cyril').area], [['ana'], 'garden']);
  // cyril stojí na móle: jeho pohyb loďkou v Močiari nepohne
  const was = { ...w.dock.boat };
  assert.ok(applied(move(w, 'cyril', ON_DOCK.x, ON_DOCK.y + 0.3)));
  assert.deepStrictEqual(w.dock.boat, was);
});

test('odchod z hry v Močiari: hráč je späť na brehu pri móle; keď v loďke nik neostal, vráti sa k mólu aj loďka', () => {
  const w = makeWorld();
  toMociar(w, 'ana', 'bob');
  // veslár odíde: spolujazdec vesluje ďalej, loďka ostáva v Močiari
  const r = run(w, act('leave', 'ana'));
  assert.ok(applied(r), reason(r));
  assert.deepStrictEqual([save(w, 'ana').area, save(w, 'ana').x, save(w, 'ana').y], ['garden', K.land.x, K.land.y]);
  assert.ok(D.isLand(w.tiles[Math.floor(K.land.y) * D.W + Math.floor(K.land.x)]), 'breh pri móle je pevná zem');
  assert.deepStrictEqual([w.dock.area, w.dock.seats], ['mociar', ['bob']]);
  assert.ok(r.outbox.some(m => m.to === 'bob' && /Teraz vesluješ ty/.test(textOf(m))));
  assert.ok(applied(move(w, 'bob', D.BOAT_ARRIVE.mociar.x - 2, D.BOAT_ARRIVE.mociar.y)), 'bob vesluje');
  // odíde aj druhý: loďka je prázdna → kotví pri móle v záhrade
  assert.ok(applied(run(w, act('leave', 'bob'))));
  assert.deepStrictEqual([save(w, 'bob').area, save(w, 'bob').x, save(w, 'bob').y], ['garden', K.land.x, K.land.y]);
  assert.deepStrictEqual([w.dock.area, w.dock.seats, w.dock.boat.x, w.dock.boat.y], ['garden', [], K.moor.x, K.moor.y]);
  // a dá sa do nej hneď znova nastúpiť z móla
  assert.ok(applied(board(w, 'cyril')));
});

test('zima: Močiar je nedostupný – loďku aj s posádkou vráti prvá zimná polnoc k mólu, v zime sa nevesluje', () => {
  const winter = 3 * D.DAYS_PER_SEASON * TPD, w = makeWorld(winter - 100);
  toMociar(w, 'ana', 'bob');
  assert.strictEqual(w.dock.area, 'mociar');
  const r = run(w, { type: 'boatDay', data: null, id: 'ev#1' });
  assert.deepStrictEqual([w.dock.area, w.dock.flip, w.dock.seats], ['mociar', false, ['ana', 'bob']], 'pred zimou sa nič nedeje');
  assert.deepStrictEqual(travels(r), []);
  w.tick = winter + 1;
  const z = run(w, { type: 'boatDay', data: null, id: 'ev#2' });
  assert.deepStrictEqual(travels(z), [['ana', 'mociar', 'garden'], ['bob', 'mociar', 'garden']]);
  assert.deepStrictEqual([w.dock.area, w.dock.flip, w.dock.seats, w.dock.boat.x, w.dock.boat.y], ['garden', true, [], K.moor.x, K.moor.y]);
  for (const key of ['ana', 'bob']) assert.deepStrictEqual([save(w, key).area, save(w, key).x, save(w, key).y], ['garden', K.land.x, K.land.y], key);
  assert.match(reason(board(w, 'ana')), /V zime leží loďka prevrátená na móle/);
  assert.strictEqual(w.dock.area, 'garden');
});

test('prázdna loďka zabudnutá v Močiari (napr. po cheate) sa o polnoci vráti k mólu', () => {
  const w = makeWorld();
  Object.assign(w.dock, { area: 'mociar', boat: { x: 20.5, y: 30.5, a: 0 }, seats: [] });
  run(w, { type: 'boatDay', data: null, id: 'ev#3' });
  assert.deepStrictEqual([w.dock.area, w.dock.boat.x, w.dock.boat.y], ['garden', K.moor.x, K.moor.y]);
});

test('uloženie: vodné kvety Močiara sa uložia podľa indexu políčka a načítajú; zlé záznamy sa preskočia', () => {
  const tiles = Areas.loadMociar(null), water = tiles.findIndex(t => t.g === 'water'), reed = tiles.findIndex(t => t.g === 'reed');
  assert.deepStrictEqual(tiles.map(t => t.g), D.buildMociar());
  assert.deepStrictEqual(Areas.saveMociar(tiles), {}, 'prázdny Močiar nezaberá v uložení nič');
  const soil = { k: 'water' as const, w: 1 as const, r: 0 as const, p: { sp: 'kotvica' as const, prog: 2, q: 3, dry: 0 }, o: 'ana' };
  must(tiles[water]).s = soil;
  const saved = Areas.saveMociar(tiles);
  assert.deepStrictEqual(saved, { [String(water)]: soil });
  const again = Areas.loadMociar(JSON.parse(JSON.stringify(saved)));
  assert.deepStrictEqual(must(again[water]).s, soil);
  assert.strictEqual(again.filter(t => t.s).length, 1);
  // kvet na trstine, neznámy druh, index mimo plochy, pôda zo záhona – nič z toho sa nenačíta
  const bad = Areas.loadMociar({ [String(reed)]: soil, [String(water)]: { ...soil, p: { ...soil.p, sp: 'nic' } }, 999999: soil, x: soil, [String(water + 1)]: { ...soil, k: 'normal' } });
  assert.strictEqual(bad.filter(t => t.s).length, 0);
  assert.strictEqual(Areas.loadMociar('nezmysel').filter(t => t.s).length, 0);
});

test('načítanie sveta: loďka z Močiara je späť pri móle a kto bol v Močiari, je na brehu pri móle; staré uloženie má loďku v záhrade', () => {
  assert.strictEqual(Dock.loadDock({ built: true, boat: { x: 3, y: 20, a: 0 }, seats: [], flip: false }).area, 'garden', 'uloženie do v15 plochu loďky nemá');
  assert.strictEqual(Dock.loadDock({ built: true, area: 'mociar', boat: { x: 20, y: 30, a: 0 }, seats: ['ana'], flip: false }).area, 'mociar');
  assert.strictEqual(Dock.loadDock({ built: false, area: 'mociar' }).area, 'garden', 'bez móla loďka nie je');
  assert.strictEqual(Dock.loadDock({ built: true, area: 'les' }).area, 'garden');
  const w = makeWorld();
  toMociar(w, 'ana', 'bob');
  save(w, 'cyril').area = 'mociar'; // poškodené uloženie: v Močiari bez loďky
  Dock.load(w);
  assert.deepStrictEqual([w.dock.area, w.dock.seats, w.dock.boat.x, w.dock.boat.y], ['garden', [], K.moor.x, K.moor.y]);
  for (const key of ['ana', 'bob', 'cyril']) assert.deepStrictEqual([save(w, key).area, save(w, key).x, save(w, key).y], ['garden', K.land.x, K.land.y], key);
});

test('3D a ladiaca mapa: trstina má model, bójky stoja na východnom okraji Močiara, loďka sa kreslí na ploche, kde je', () => {
  const tiles = D.buildMociar().map(g => ({ g }));
  for (const se of [0, 1, 2, 3]) {
    const grid = W3.buildGrid(tiles, se, MW, 'mociar'), types = new Map<string, number>();
    for (const f of grid.fine) types.set(f.type, (types.get(f.type) ?? 0) + 1);
    assert.strictEqual(types.get('reed'), tiles.filter(t => t.g === 'reed').length, 'každá trstina má model, obdobie ' + se);
    assert.strictEqual(types.get('tree'), tiles.filter(t => t.g === 'tree').length);
    assert.strictEqual(types.get('edge'), D.MOCIAR_EDGE.length);
    assert.ok(grid.fine.filter(f => f.type === 'edge').every(f => f.tile.x === MW - 1));
  }
  assert.ok(W3.FINE_MODELS.some(m => m.id === 'reed-0'), 'trstina je v zozname modelov ladiacej stránky');
  assert.strictEqual(MapCore.KINDS.reed, 'bush');
  // ladiaca mapa: loďka v Močiari sa nekreslí v záhrade a naopak; vodný kvet Močiara je na mape
  const water = tiles.findIndex(t => t.g === 'water');
  const state = { tick: 0, saves: {}, dock: { built: true, area: 'mociar', boat: { x: 30.5, y: 33.5, a: 0 }, seats: ['ana'], flip: false },
    mociar: { [String(water)]: { k: 'water', w: 1, r: 0, p: { sp: 'kotvica', prog: 1, q: 3, dry: 0 }, o: 'ana' } } };
  const mapOf = (area: string): MapCore.AreaMap => { const m = MapCore.buildTiles(D, area, { state }); if ('error' in m) throw new Error(m.error); return m; };
  assert.deepStrictEqual([mapOf('garden').boat, mapOf('mociar').boat?.x, mapOf('mociar').boat?.seats], [null, 30.5, ['ana']]);
  assert.strictEqual(must(mapOf('mociar').tiles[water]).s?.p?.sp, 'kotvica');
});

// ---------- Server: migrácia v15 → v16, preplávanie cez WebSocket ----------
function freePort(): Promise<number> { return new Promise(r => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const p = portOf(srv); srv.close(() => { r(p); }); }); }); }
type Server = ChildProcessByStdio<null, Readable, Readable>;
function startServer(dataDir: string, port: number): Promise<Server> {
  const proc = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'server', 'server.ts')], {
    env: Object.assign({}, process.env, { PORT: String(port), DATA_DIR: dataDir, DAY_SECONDS: '100000', JOURNAL: '0' }), stdio: ['ignore', 'pipe', 'pipe']
  });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { reject(new Error('server sa nespustil')); }, 8000);
    proc.stdout.on('data', (d: Buffer) => { if (/beží/.test(String(d))) { clearTimeout(t); resolve(proc); } });
    proc.on('exit', c => { clearTimeout(t); reject(new Error('server skončil ' + String(c))); });
  });
}
function stopServer(proc: Server): Promise<void> { return new Promise(r => { proc.removeAllListeners('exit'); proc.on('exit', () => { r(); }); proc.kill('SIGTERM'); }); }

test('server: uloženie v15 (fixtúra zo servera) sa prevedie na v16 – Močiar bez kvetov, loďka v záhrade, záhrada sa nezmení', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-mociar-'));
  const port = await freePort();
  fs.writeFileSync(path.join(dir, 'room-stary.json'), JSON.stringify(SAVE_V15));
  const proc = await startServer(dir, port);
  try {
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket('ws://127.0.0.1:' + port), t = setTimeout(() => { ws.close(); reject(new Error('bez odpovede')); }, 5000);
      ws.on('open', () => { ws.send(JSON.stringify({ t: 'join', room: 'stary', name: 'Eva' })); });
      ws.on('message', raw => {
        const m = parseMsg(raw);
        if (m.t === 'dock') { assert.strictEqual(m.area, 'garden'); clearTimeout(t); ws.close(); resolve(); }
      });
    });
    await new Promise(r => setTimeout(r, 300));
  } finally { await stopServer(proc); }
  try {
    const saved = readJson<SaveFile>(path.join(dir, 'room-stary.json'));
    assert.deepStrictEqual([saved.v, saved.migratedFrom, saved.mociar, saved.dock.area], [16, 15, {}, 'garden']);
    // svet medzitým dobehol čas (rastliny rástli či uschli) – porovnáme, čo sa migráciou nemá zmeniť: kde je pôda a kde stoja objekty
    assert.deepStrictEqual(saved.tiles.map(t => !!t.s), SAVE_V15.tiles.map(t => !!t.s), 'pôda v záhrade ostala');
    const where = (o: SaveFile['objects']['list'][number]): unknown[] => [o.id, o.kind, o.area, o.x, o.y];
    assert.deepStrictEqual(saved.objects.list.map(where), SAVE_V15.objects.list.map(where), 'záhony a pozemky ostali');
    for (const key of Object.keys(SAVE_V15.saves)) assert.strictEqual(saved.saves[key]?.coins, SAVE_V15.saves[key as keyof typeof SAVE_V15.saves].coins, 'uloženie hráča ' + key);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('server: uloženie v16 (fixtúra zo servera) – hráčka je s loďkou v Močiari, kde rastie kosatec; po načítaní je na brehu pri móle a kvet ostal', async () => {
  // fixtúra: Anka sedí v loďke v Močiari (dock.area, saves.anka.area) a pri brehu zasadila kosatec
  assert.deepStrictEqual([SAVE_V16.v, SAVE_V16.dock.area, SAVE_V16.dock.seats, must(SAVE_V16.saves['anka']).area], [16, 'mociar', ['anka'], 'mociar']);
  const planted = Object.entries(SAVE_V16.mociar);
  assert.ok(planted.length >= 1 && planted.every(([i, s]) => D.waterSpot('mociar', Number(i)) && D.isWaterSoil(s)));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-mociar-'));
  const port = await freePort();
  fs.writeFileSync(path.join(dir, 'room-mociar.json'), JSON.stringify(SAVE_V16));
  const proc = await startServer(dir, port);
  try {
    const got = await new Promise<{ area: string; x: number; y: number; dock: string }>((resolve, reject) => {
      const ws = new WebSocket('ws://127.0.0.1:' + port), t = setTimeout(() => { ws.close(); reject(new Error('bez odpovede')); }, 5000);
      let wel: { area: string; x: number; y: number } | null = null;
      ws.on('open', () => { ws.send(JSON.stringify({ t: 'join', room: 'mociar', name: 'Anka' })); });
      ws.on('message', raw => {
        const m = parseMsg(raw);
        if (m.t === 'welcome') wel = { area: m.area, x: m.x, y: m.y };
        if (m.t === 'dock' && wel) { clearTimeout(t); ws.close(); resolve({ ...wel, dock: m.area }); }
      });
    });
    assert.deepStrictEqual(got, { area: 'garden', x: K.land.x, y: K.land.y, dock: 'garden' });
    await new Promise(r => setTimeout(r, 300));
  } finally { await stopServer(proc); }
  try {
    const saved = readJson<SaveFile>(path.join(dir, 'room-mociar.json'));
    assert.deepStrictEqual([saved.v, saved.migratedFrom ?? null, saved.dock.area, saved.dock.seats], [16, null, 'garden', []]);
    assert.deepStrictEqual(Object.keys(saved.mociar), Object.keys(SAVE_V16.mociar), 'kvety v Močiari ostali');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
