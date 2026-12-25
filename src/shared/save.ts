// Uloženie sveta (data/room-<id>.json) vo verzii SAVE_VERSION 14 – presne tak, ako ho zapíše serialize() v src/server/server.ts.
// Typ opisuje existujúci formát, nemení ho (#122, fáza 2). Staršie verzie prevedie migrate() na tento tvar.
// Kľúč hráča (PlayerKey) je meno malými písmenami; v uloženiach sa ním odkazuje na hráča (saves, vlastník pôdy, zákazky…).
// test/save-v14.fixture.ts drží uloženie zo skutočného servera a prekladač ho kontroluje voči SaveFile (npm run typecheck).
import type { AreaId, Batch, BoatArea, CoverId, FestivalId, GiverId, Ground, ItemId, Look, SpeciesId, TillKind, ZahonFrame, ZahonShape } from './data.ts';

export type PlayerKey = string;
export type Weather = 'sun' | 'rain' | 'snow';
export type WorldMode = 'running' | 'paused';
// Počty predmetov (id → kusy) a várky s vekom (odrezané kvety a ľad; súčet várok = počet v inv)
export type Inventory = Partial<Record<ItemId, number>>;
export type Batches = Partial<Record<ItemId, Batch[]>>;

// ---- Políčka ----
// Rastlina na obrobenom políčku. prog = dni rastu (od sp.days kvitne), q = kvalita 0–3, dry = dni bez vody;
// wild = z divého semienka, d = uschla / zahynula (why = prečo), oos = dni mimo svojho obdobia,
// b = požehnaná elixírom večnej jari, bt = krok, od ktorého kvitne (null = trvalka znova rastie)
export interface Plant {
  sp: SpeciesId;
  prog: number;
  q: number;
  dry: number;
  wild?: 1;
  d?: 1;
  why?: string;
  oos?: number;
  b?: 1;
  bt?: number | null;
}
// Obrobená pôda: k = druh pôdy, w = poliata (0/1), r = pohnojená kompostom (0/1), p = rastlina, o = kto políčko prekopal
export interface Soil {
  k: TillKind;
  w: number;
  r: number;
  p: Plant | null;
  o: PlayerKey;
}
// Políčko záhrady v uložení: len pôda (zem je z generátora) a otvor vysekaný v zamrznutej vode
export interface SavedTile {
  s: Soil | null;
  cut?: 1;
}
// Ručne zmenená zem políčka (#153, cheat z ladiacej stránky): g = položená zem, was = zem z generátora (na vrátenie).
// Plocha → index políčka → zmena; verzia 13 (staršie uloženia nemajú = nič zmenené).
export interface GroundOverride { g: Ground; was: Ground }
export type GroundOverrides = Partial<Record<AreaId, Partial<Record<string, GroundOverride>>>>;
// Políčko hôr v uložení: 0 = nič, inak zásoba ľadu (vrstvy), otvor vo vode a vodný kvet v plese (#38, staršie uloženia ho nemajú)
export type SavedHoryTile = 0 | { ice?: number; cut?: 1; s?: Soil };
// Močiar (#200): len políčka vody, na ktorých niečo rastie (index políčka → pôda s vodným kvetom); zem je z generátora
export type SavedMociar = Partial<Record<string, Soil>>;

// ---- Hráč ----
export interface PlayerSave {
  coins: number;
  water: number;
  inv: Inventory;
  fb?: Batches;
  recipes: string[];          // objavené recepty kotlíka (kľúč = zoradené id troch kvetov)
  seen: SpeciesId[];          // herbár
  vily: number;               // do ktorého kroku trvá elixír víl (0 = nie)
  look: Look | null;
  talked: boolean;            // už sa rozprával s babkou
  rep: number;
  up: { can: number; composter: number };
  x: number;
  y: number;
  area?: AreaId;              // staršie uloženia ju nemajú (= záhrada)
  lastTick?: number;          // kedy bol hráč naposledy v hre
  wellFern?: number;          // v ktorom období (seasonNo) mu studňa naposledy dala papraďové semienko
  orders?: string[];          // id otvorených objednávok v knihe ('<tovar>#<n>'; limit podľa reputácie, záložka Moje)
  away?: AwayTrades;          // obchody z knihy objednávok, kým nebol v hre (súhrn po prihlásení, #112)
  box?: { inv: Inventory; fb: Batches };   // na vyzdvihnutie na trhu (Moje): kúpené cez Dopyt, vrátené z vypršanej ponuky, zvädnuté z ponuky
}
// Súhrn obchodov offline hráča: kľúč 'buy:<tovar>' / 'sell:<tovar>' → kusy a mince
export type AwayTrades = Partial<Record<string, { n: number; c: number }>>;

// ---- Udalosti v plánovači (engine.js) ----
interface EventBase<T extends string, D> {
  at: number;
  seq: number;
  type: T;
  data: D;
  key?: string;               // unikátna či periodická udalosť
  periodic?: true;
}
export type SavedEvent =
  | EventBase<'dawn' | 'hourly' | 'delivery' | 'npc_jano' | 'npc_fero' | 'npc_zuzka' | 'webDawn' | 'kriziakTrip' | 'boatDay' | 'vehSeason', null>   // vehSeason: fúrik a sane (#158), doplnené pri #161
  | EventBase<'festAnnounce' | 'festStart' | 'festEnd', { id: FestivalId }>
  | EventBase<'jano_sell', { sp: SpeciesId; n: number }>
  | EventBase<'cExpire' | 'cDue', { id: number }>
  | EventBase<'oExpire' | 'oWilt', { item: ItemId; n: number }>
  | EventBase<'scavDone', { key: PlayerKey; n: string; i: number; seeds: boolean }>
  | EventBase<'vilyEnd' | 'loomDone', { key: PlayerKey }>
  | EventBase<'pullDone', { key: PlayerKey; id: number; n: string }>
  | EventBase<'spider', { id: string }>
  | EventBase<'kriziak', { area: AreaId }>
  | EventBase<'weave', { o: number }>;
export type EventType = SavedEvent['type'];

// ---- Trh a zákazky (economy.js) ----
export interface ActiveFestival {
  id: FestivalId;
  name: string;
  icon: string;
  mult: Partial<Record<SpeciesId, number>>;
  until: number;
}
// Kniha objednávok (#112): jedna kniha na tovar a záhradu. Objednávka je dopyt (buy: najviac p mincí za kus) alebo
// ponuka (sell: aspoň p za kus); jej záloha (escrow) je v nej samej – mince dopytu (coins = rem × p) alebo tovar ponuky
// (rem kusov; kvety aj s várkami fb, aby si niesli vek). Vlastník je hráč (pl) alebo postava (npc), nikdy oboje.
export type NpcId = 'vo' | 'jano' | 'fero' | 'zuzka';   // vo = veľkoobchodník (predáva semienka a kompost, vykupuje)
export type Trader = Exclude<NpcId, 'vo'>;
export type OrderSide = 'buy' | 'sell';
export interface Order {
  n: number;                  // číslo v knihe tovaru; poradie zadania (FIFO), id objednávky je '<tovar>#<n>'
  side: OrderSide;
  pl?: PlayerKey;
  npc?: NpcId;
  nm: string;                 // meno vlastníka na zobrazenie ('' = veľkoobchodník)
  p: number;                  // limitná cena za kus (celé mince)
  q: number;                  // zadané kusy
  rem: number;                // ešte nevybavené kusy
  at: number;                 // kedy bola zadaná (krok) – starnutie priority
  exp: number | null;         // kedy vyprší (null = veľkoobchodník, ten ceny obnovuje sám)
  coins: number;              // záloha dopytu
  fb?: Batch[];               // várky ponuky kvetov (súčet n = rem)
  ioc?: 1;                    // okamžitý príkaz: čo sa hneď nevybaví, zruší sa (v knihe nikdy nezostane)
  dead?: number;              // ponuka kvetov: koľko kusov v nej zvädlo
  cx?: number;                // koľko kusov sa zrušilo, lebo sa prekrývala s inou objednávkou toho istého hráča
}
export interface Book {
  next: number;               // ďalšie číslo objednávky
  orders: Partial<Record<string, Order>>;   // číslo → objednávka
  vo: NpcAccount;             // pokladňa veľkoobchodníka pre tento tovar (mince na výkup, voľný tovar) – každý tovar zvlášť,
                              // aby sa obchody s rôznym tovarom nikdy nestretli na jednom účte
  q?: string;                 // čím bol cenník veľkoobchodníka naposledy vypísaný (zásoba, mince, sviatok, obdobie, jeho objednávky) – bez zmeny sa nepočíta znova
  tr?: [number, number, number][];   // posledné obchody [krok, cena za kus, kusy] za Bk.TRADE_DAYS dní (graf pri posuvníku ceny)
}
// Účet postavy: voľné mince a tovar (to, čo je v jej objednávkach, je v ich zálohe)
export interface NpcAccount {
  coins: number;
  inv: Inventory;
  fb: Batches;
}
export interface Market {
  // zásoba veľkoobchodníka (odvodená: voľný tovar + ponuky v knihe; prepočíta ju každé obnovenie jeho cien) – z nej sú ceny
  seeds: Partial<Record<SpeciesId, { stock: number }>>;
  flowers: Partial<Record<SpeciesId, { stock: number; fest?: number }>>;   // fest = sviatočný násobok výkupnej ceny
  compost: { stock: number };
  hist: Partial<Record<ItemId, number[]>>;   // posledné ceny (graf na trhu)
  news: { tick: number; text: string }[];    // najnovšia prvá
  festival: ActiveFestival | null;
  books: Partial<Record<ItemId, Book>>;
  npcs: Record<Trader, NpcAccount>;           // postavy (veľkoobchodník má pokladňu v knihe každého tovaru)
}
// Trh v uloženiach pred verziou 13 (bez knihy objednávok): vstup migrácie (Mkt.initBooks) a typ starších fixtúr
export type MarketV12 = Omit<Market, 'books' | 'npcs'> & {
  npcs: { jano: { coins: number }; fero: { coins: number; hold: Partial<Record<SpeciesId, number>> } };
};
export type ContractKind = 'short' | 'long' | 'big';
export interface Contract {
  id: number;
  kind: ContractKind;
  giver: GiverId;
  sp: SpeciesId;
  n: number;
  got: number;
  reward: number;
  item: { id: ItemId; n: number } | null;   // odmena navyše (veľké zákazky)
  rep: number;
  posted: number;
  openUntil: number;
  due: number;
  takenBy: PlayerKey | null;
}
export interface Contracts {
  list: Contract[];
  nextId: number;
}

// ---- Stavby, pavučiny ----
export interface Icehouse {
  built: boolean;
  ice: number;
  bl: number;                 // vložené prikrývky (izolácia)
}
export interface Dielna {
  built: boolean;
  loom: boolean;
  job: { key: PlayerKey; at: number } | null;   // kto tká a kedy bude prikrývka hotová
  ready: Partial<Record<PlayerKey, number>>;    // hotové prikrývky čakajúce na tkáča
}
// Mólo a loďka (#160): built = mólo stojí (s ním aj loďka); boat = stred loďky a smer prove (uhol v rovine x/y);
// seats = kto v nej sedí (kľúče hráčov, prvý vesluje); flip = loďka leží prevrátená na móle (zima);
// area = na ktorej ploche loďka je (#200): v záhrade, alebo preplávala cez okraj jazierka do Močiara
export interface Dock {
  built: boolean;
  area: BoatArea;
  boat: { x: number; y: number; a: number };
  seats: PlayerKey[];
  flip: boolean;
}
// Mólo v uloženiach do v15 (fixtúry migrácie): loďka ešte nemala plochu – bola vždy v záhrade
export type DockV15 = Omit<Dock, 'area'>;
// Pavučina zaberá n políčok od (x, y), ax 0 = vodorovne, 1 = zvisle; o = majiteľ (index pavúka);
// in = kto je práve v pavučine a z ktorej strany prišiel (±1)
export interface Web {
  id: number;
  x: number;
  y: number;
  ax: 0 | 1;
  n: number;
  silk: number;
  o: number;
  in?: Partial<Record<PlayerKey, 1 | -1>> | undefined;   // návrh ho po vyjdení z pavučiny nastaví na undefined (v JSON chýba)
}
export interface Webs {
  list: Web[];
  nid: number;
  pend: Partial<Record<string, number[]>>;   // index pavúka → kroky, kedy znova utká roztrhnutú pavučinu
}
export type CornerArea = 'garden' | 'hory';
// ---- Doprava (#158): fúrik a sane, spoločné pre celú záhradu ----
// Poloha (area, x, y) a natočenie a (radiány, smer „dopredu“), koľko ľadu vezú; kto ich tlačí či ťahá (driver)
// a kto v nich sedí (passenger) – obaja sa pri načítaní vymažú (hráč po reštarte nie je pripojený).
export type VehicleId = 'furik' | 'sane';
export interface Vehicle {
  bought: boolean;
  area: AreaId;
  x: number;
  y: number;
  a: number;
  ice: number;
  fb: Batch[];                // várky ľadu (vek, ako v batohu) – ľad sa vo fúriku topí rovnako ako v batohu
  usable: boolean;            // dá sa teraz používať (obdobie) – prepína ho udalosť vehSeason na začiatku obdobia
  driver: PlayerKey | null;
  passenger: PlayerKey | null;
}
export type Vehicles = Record<VehicleId, Vehicle>;
// ---- Umiestnené objekty (#156, #178): spoločná vrstva nad políčkami ----
// Zatiaľ len pozemky budov (kind 'lot', v = pre ktorú budovu). Pozemok ostane aj po postavení – drží polohu budovy.
// Poloha (x, y) = ľavý horný roh na ploche area; o = kto objekt umiestnil (pozemky z generátora ho nemajú).
export type LotFor = 'icehouse' | 'dielna';
export interface LotObject {
  id: number;
  area: AreaId;
  x: number;
  y: number;
  kind: 'lot';
  v: LotFor;
  o?: PlayerKey;
}
// Záhon (#179): jedno políčko, 8 × 8 bodov (sx, sy 0–7). Na bode je kvet (p) alebo pokryv (c). w = poliaty dnes (celý záhon
// naraz), r = pohnojený kompostom; o = kto ho položil (do jeho herbára pribudnú divé kvety, ako pri prekopanom políčku).
export interface ZahonSpot { sx: number; sy: number; p?: Plant; c?: CoverId }
export interface ZahonObject {
  id: number;
  area: AreaId;
  x: number;
  y: number;
  kind: 'zahon';
  v: ZahonFrame;
  sh?: ZahonShape;            // tvar (#186): bez neho štvorec; šikmý a oblý sú rohové záhony
  rot?: 0 | 1 | 2 | 3;        // otočenie tvaru o 90° v smere hodinových ručičiek (nepoužíva sa pri štvorci)
  w: number;
  r: number;
  spots: ZahonSpot[];
  o: PlayerKey;
}
export type GardenObject = LotObject | ZahonObject;
export interface Objects {
  list: GardenObject[];
  nid: number;
}

// ---- Celé uloženie ----
export interface SaveFile {
  v: 16;
  tick: number;
  wall: number;               // reálny čas (ms) k času tick
  mode: WorldMode;
  daySeconds: number;
  seed: string;               // semienko sveta (náhoda návrhov)
  step: number;               // počítadlo kôl enginu
  seq: number;                // počítadlo udalostí
  events: SavedEvent[];
  weather: Weather;
  saves: Partial<Record<PlayerKey, PlayerSave>>;
  storage: Inventory;
  storageFb: Batches;
  market: Market;
  contracts: Contracts;
  fairyNight: number;
  eternal: boolean;
  migratedFrom?: number;      // z ktorej verzie bol svet prevedený (nový svet ju nemá)
  scav: Partial<Record<string, number>>;   // index políčka → hodina, v ktorej ho niekto prehľadal
  scavSalt: number;
  icehouse: Icehouse;
  dielna: Dielna;
  redeem: Inventory;          // čo dostane prvý hráč po migrácii v11 a v12 (veci z uvoľnených políčok)
  dock: Dock;
  objects: Objects;           // umiestnené objekty (#178), od v15
  pomedzieSeed: number;
  up: { plots: number };
  lesSeed: number;
  glacierFed: number;
  plotsUsed: number;
  maxRep: number;
  webs: Webs;
  corners: Record<CornerArea, string[]>;
  vehicles?: Vehicles;        // fúrik a sane (#158): staršie uloženia ho nemajú, pri načítaní sa doplní (bez zmeny verzie)
  tiles: SavedTile[];
  hory: SavedHoryTile[];
  mociar: SavedMociar;        // vodné kvety v Močiari (#200), od v16
  les: string;                // rozloženie Lesa divov, jeden znak na políčko (D.LES_CODE); políčka zmenené cheatom s pôvodnou zemou
  ground?: GroundOverrides;   // verzia 12: zem zmenená cheatom (#153); uloženia do verzie 11 ju nemajú
}
