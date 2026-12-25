// Plochy sveta (záhrada, hory, Les na pomedzí, Les divov, Močiar): políčka každej plochy, hranice, prechody a príchodové miesta.
// Čisté funkcie nad stavom sveta (room) – server ich len volá.
// room.tiles = záhrada, room.hory = hory (ice.js), room.pomedzie = Les na pomedzí (len zo semienka room.pomedzieSeed),
// room.les = Les divov (rozloženie zo semienka room.lesSeed, uložené so svetom – saveLes / loadLes)
import crypto from 'node:crypto';
import * as D from '../shared/data.ts';
import type { AreaId } from '../shared/data.ts';
import type { GroundOverrides, SavedMociar } from '../shared/save.ts';
import { isPlaceable } from '../shared/cheats.ts';
import { isRecord, lookup, must } from '../shared/util.ts';
import type { AreaTilesWorld, Tile } from './world.ts';

const AREA_TILES: Readonly<Partial<Record<AreaId, 'hory' | 'pomedzie' | 'les' | 'mociar'>>> = { hory: 'hory', pomedzie: 'pomedzie', les: 'les', mociar: 'mociar' };
export function areaTiles(room: AreaTilesWorld, area: string): Tile[] { return room[lookup(AREA_TILES, area) || 'tiles']; }
export function newSeed(): number { return crypto.randomBytes(4).readUInt32LE(0); }

// Les na pomedzí sa nemení – rozloženie je celé zo semienka sveta, uloží sa len semienko.
export function loadPomedzie(seed: number): Tile[] { return D.buildPomedzie(seed).map(g => ({ g })); }

// Les divov sa ukladá celý (jeden znak na políčko) – rozloženie sveta ostane rovnaké, aj keď sa generátor neskôr zmení.
// Neplatné alebo chýbajúce uloženie → rozloženie zo semienka.
export const LES_CODE = D.LES_CODE;
// Políčko zmenené cheatom (#153) sa uloží so zemou z generátora (was) – zmena je zvlášť vo world.ground a dá sa vrátiť.
export function saveLes(room: Pick<AreaTilesWorld, 'les'> & { ground?: GroundOverrides | undefined }): string {
  const ov = room.ground && room.ground.les;
  return room.les.map((t, i) => lookup(LES_CODE, ov?.[String(i)]?.was ?? t.g) ?? '').join('');
}
// Zem zmenená cheatom (#153) sa po načítaní plochy položí na jej políčka (neplatné indexy a zem sa preskočia)
export function applyGround(room: AreaTilesWorld, ground: GroundOverrides | null | undefined): void {
  for (const area of D.AREAS) {
    const ov = ground && ground[area], tiles = areaTiles(room, area);
    if (!ov) continue;
    for (const [i, o] of Object.entries(ov)) { const t = tiles[Number(i)]; if (t && o && isPlaceable(o.g)) t.g = o.g; }
  }
}
export function loadLes(saved: unknown, seed: number): Tile[] { return (D.decodeLes(saved) || D.buildLes(seed)).map(g => ({ g })); }

// Močiar (#200): zem je vždy z generátora (rovnaká v každom svete), ukladajú sa len vodné kvety (index políčka → pôda).
// Neplatné záznamy (zlý index, nie voda, nie vodný kvet) sa preskočia.
export function loadMociar(saved: unknown): Tile[] {
  const tiles: Tile[] = D.buildMociar().map(g => ({ g }));
  if (isRecord(saved)) for (const [k, s] of Object.entries(saved)) {
    const t = tiles[Number(k)];
    if (t && t.g === 'water' && D.isWaterSoil(s)) t.s = s;
  }
  return tiles;
}
export function saveMociar(mociar: readonly Tile[]): SavedMociar {
  const out: SavedMociar = {};
  mociar.forEach((t, i) => { if (t.s) out[String(i)] = t.s; });
  return out;
}

// Je políčko (x, y) na ploche?
export function inside(area: string, x: number, y: number): boolean { const { w, h } = D.areaSize(area); return x >= 0 && y >= 0 && x < w && y < h; }
// Poloha hráča vždy vnútri plochy (kúsok od okraja) – z mriežky sa vyjsť nedá
export function clampPos(area: string, x: number, y: number): { x: number; y: number } {
  const { w, h } = D.areaSize(area);
  return { x: Math.max(0.2, Math.min(w - 0.2, x)), y: Math.max(0.2, Math.min(h - 0.2, y)) };
}

// Na ktorom prechode stojí hráč: vráti cieľovú plochu, alebo null.
export function gateTarget(tiles: readonly Pick<Tile, 'g'>[], area: string, x: number, y: number): AreaId | null {
  const tx = Math.floor(x), ty = Math.floor(y);
  if (!inside(area, tx, ty)) return null;
  if (must(tiles[ty * D.areaSize(area).w + tx]).g !== 'gate') return null;
  const g = D.gateAt(area, tx, ty);
  return g ? g.to : null;
}
