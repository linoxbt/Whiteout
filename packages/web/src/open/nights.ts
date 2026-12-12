/**
 * The story nights: six practice nights in Hollowmere before the live hunt. Each one
 * adds one thing to do and shows one piece of the Sui design (docs/story.md, section 4).
 *
 * A night is the town's rules with parts turned off or on, a short story, a checklist
 * of goals the HUD shows, a win and a fail condition, and the villagers' missions.
 */
import { HUNT_MS, OPEN_NIGHT, type NightRules, type TownGame, type Villager } from '../town/sim';

export interface Goal {
  text: string;
  done: boolean;
  /** Shown as a running count, e.g. "1/2". */
  count?: string;
  failed?: boolean;
  /** A bonus goal: shown and scored, but the night can be won without it. */
  bonus?: boolean;
}

export interface Night {
  n: number;
  title: string;
  /** Who asks Lofi for help, and what they say. */
  teller: string;
  story: string;
  /** What is new in this night (one line). */
  learn: string;
  /** Which piece of the Sui design it stands for. */
  proves: string;
  rules: NightRules;
  /** Set up the night after the town is built. */
  start?: (g: TownGame) => void;
  /** A villager's mission line when Lofi talks to them (null: their usual clue). */
  talk?: (g: TownGame, v: Villager) => string | null;
  goals: (g: TownGame) => Goal[];
  /** 'fail' ends the night early; 'win' ends it with a win. */
  outcome: (g: TownGame) => 'win' | 'fail' | null;
  win: string;
  fail: string;
}

const CAST = ['Mira', 'Bjorn', 'Ines', 'Tomas', 'Hester', 'Odile', 'Gus', 'Pip'];
const found = (g: TownGame) => g.player.carrying != null || g.player.rank !== null;
const home = (g: TownGame) => g.player.rank !== null;

export const NIGHTS: Night[] = [
  {
    n: 1,
    title: 'First Light',
    teller: 'Pip, the lamplighter',
    story:
      '“The storm is coming and my lamps won’t last. One small Ember is hidden on our street. Ask around, find it, and bring it to the Great Lantern by the bus stop, so the square stays lit tonight.”',
    learn: 'Talk to villagers, search a house at its door, carry the Ember home. Try tapping a far house: its seal will not open.',
    proves: 'Seal: a door opens only for whoever stands on its step. Even the people who made the game cannot open it from afar.',
    rules: { relics: 1, keep: 'near', rivals: 0, hazards: false, blizzards: false, limitMs: null, carry: true, villagers: CAST },
    goals: (g) => [
      { text: 'Knock on a far door (tap a house)', done: g.knocks > 0, bonus: true },
      { text: 'Talk to two villagers', done: g.talkedTo.size >= 2, count: `${Math.min(2, g.talkedTo.size)}/2`, bonus: true },
      { text: 'Find the Ember', done: found(g) },
      { text: 'Carry it to the Great Lantern', done: home(g) },
    ],
    outcome: (g) => (home(g) ? 'win' : null),
    win: 'The square is lit. Pip can put the ladder away for one night.',
    fail: 'The Ember is still out there.',
  },
  {
    n: 2,
    title: 'Thin Ice',
    teller: 'Ines, by the lake',
    story:
      '“The lake froze, but not everywhere. Where the ice is thin it sings, and so do the deep drifts. Fall in and you’ll be stuck for a while. Odile’s cocoa at the café keeps you warm through one fall.”',
    learn: 'Hidden thin ice and deep drifts freeze you. Hot cocoa saves you once. Villagers warn of danger.',
    proves: 'Crevasses in the contract: every danger was placed in the sealed deal before the night began, and nobody can move one to trap you.',
    rules: { relics: 1, keep: 'far', rivals: 0, hazards: true, blizzards: false, limitMs: null, carry: true, villagers: CAST },
    goals: (g) => [
      { text: 'Freeze no more than twice', done: home(g) && g.player.freezes <= 2, count: `${g.player.freezes}/2`, failed: g.player.freezes > 2 },
      { text: 'Find the Ember', done: found(g) },
      { text: 'Carry it to the Great Lantern', done: home(g) },
    ],
    outcome: (g) => (g.player.freezes > 2 ? 'fail' : home(g) ? 'win' : null),
    win: 'Across the ice and home. Ines says you walk like a local now.',
    fail: 'Three falls: the cold got you this time. Ask about danger, and get cocoa first.',
  },
  {
    n: 3,
    title: 'Whispers',
    teller: 'Mira, at her window',
    story:
      '“The Ember is in one of these houses, and everyone on the street saw a piece of it: a light, a roof colour, a house that is empty. Listen before you kick in doors.”',
    learn: 'Clues are the skill: a direction, a roof colour, a danger, an empty house. A torn map marks a quarter of town.',
    proves: 'Clues are signed in the deal, so they are always true. No villager can lie and no host can plant a false lead.',
    rules: { relics: 1, rivals: 0, hazards: false, blizzards: false, limitMs: null, carry: false, villagers: CAST },
    goals: (g) => [
      { text: 'Ask three villagers', done: g.talkedTo.size >= 3, count: `${Math.min(3, g.talkedTo.size)}/3`, bonus: true },
      {
        text: 'Find the Ember in fewer than five searches',
        done: found(g) && g.player.houses <= 4,
        count: `${g.player.houses}/4`,
        failed: !found(g) && g.player.houses >= 4 && !g.player.searching,
      },
    ],
    outcome: (g) => (found(g) ? 'win' : g.player.houses >= 4 && !g.player.searching ? 'fail' : null),
    win: 'Four doors or fewer. The street noticed: you listen.',
    fail: 'Four houses, no Ember. The whispers knew where it was: ask before you search.',
  },
  {
    n: 4,
    title: 'Borrowed Wheels',
    teller: 'Bjorn, the baker',
    story:
      '“It’s across town and the night is getting colder. Talk to me and I’ll lend you my car keys: any parked car will open for you. Hurry, Pip is losing lamps.”',
    learn: 'Get keys, climb into a parked car (F), and drive. Traffic stops for people; you should too.',
    proves: 'Every move is a real step on chain. In the live hunt a session key signs them, so there are no wallet pop-ups.',
    rules: { relics: 1, keep: 'far', rivals: 0, hazards: true, blizzards: true, limitMs: 150_000, carry: false, villagers: CAST },
    talk: (g, v) => {
      if (v.name !== 'Bjorn') return null;
      if (g.player.keys) return 'Drive gently, they are my only keys. The Ember is across town.';
      g.player.keys = true;
      g.say('Bjorn lent you his car keys. Parked cars open for you now (F).', 'item');
      return 'Here, take my keys. Any parked car will do. Go!';
    },
    goals: (g) => [
      { text: 'Borrow car keys (ask Bjorn)', done: g.player.keys, bonus: true },
      { text: 'Find the Ember before half the lamps are out', done: found(g), failed: g.over && !found(g) },
    ],
    outcome: (g) => (found(g) ? 'win' : g.timeLeft <= 0 ? 'fail' : null),
    win: 'Across town in time. Bjorn wants his car back, mostly in one piece.',
    fail: 'Half the lamps are out. Borrow the keys sooner, and stay on the road.',
  },
  {
    n: 5,
    title: 'Lantern Light',
    teller: 'Hester, at the store',
    story:
      '“The fog is thick tonight. Take a flashlight from my store: shine it and you’ll see the dangers around you, and an Ember close by will glow through the walls. Not a single fall, mind.”',
    learn: 'A flashlight (Q) marks nearby dangers and makes a close Ember glow.',
    proves: 'Goggles in the contract: for a few steps Seal lets you read the tiles next to you, not only your own. The chain decides what you may see.',
    rules: { relics: 1, keep: 'far', rivals: 0, hazards: true, blizzards: false, limitMs: null, carry: true, villagers: CAST },
    start: (g) => {
      // A thicker night: more ice and drifts.
      const sec = g.town.secret;
      let extra = 0;
      for (let i = 0; i < g.town.tiles.length && extra < 8; i += 37) {
        const t = g.town.tiles[i];
        if ((t === 0 || t === 4) && Math.abs((i % 24) - g.lantern.x) + Math.abs(Math.floor(i / 24) - g.lantern.y) > 3 && Math.abs((i % 24) - 12) + Math.abs(Math.floor(i / 24) - 19) > 2) {
          sec.hazards.add(i);
          extra++;
        }
      }
    },
    goals: (g) => [
      { text: 'Get a flashlight at the store', done: g.player.flashlights > 0 || g.lightsUsed > 0, bonus: true },
      { text: 'Shine it near the Ember (Q)', done: g.glimpsed, bonus: true },
      { text: 'No falls', done: home(g) && g.player.freezes === 0, failed: g.player.freezes > 0 },
      { text: 'Carry the Ember to the Great Lantern', done: home(g) },
    ],
    outcome: (g) => (g.player.freezes > 0 ? 'fail' : home(g) ? 'win' : null),
    win: 'Not one fall. Hester says keep the flashlight.',
    fail: 'You fell. Shine the flashlight before you cross open snow.',
  },
  {
    n: 6,
    title: 'Rivals in the Snow',
    teller: 'Elder Maren',
    story:
      '“Three other yetis came down the mountain tonight. There are three Embers. Whoever lights the Great Lantern first is remembered best. A find near the square is worth more than a far one: they can still beat you home.”',
    learn: 'Race Ava, Bram and Cyra. An Ember counts when it reaches the Lantern, so the run home matters.',
    proves: 'Ranked relics paid from the town chest (the Move escrow), in the order the contract records them: 60%, 25%, 15%.',
    rules: { ...OPEN_NIGHT, carry: true, limitMs: HUNT_MS, villagers: CAST },
    goals: (g) => [
      { text: 'Find an Ember', done: found(g) },
      { text: 'Carry it to the Great Lantern', done: home(g) },
      { text: 'Place in the top three', done: home(g), failed: g.over && !home(g) },
    ],
    outcome: (g) => (home(g) ? 'win' : g.over ? 'fail' : null),
    win: 'You lit the Lantern. Next: the real night, with real players.',
    fail: 'The rivals got all three home. Ask early, and find one near the square.',
  },
];

const KEY = 'hollowmere.nights';

/** The highest night won on this device (0: none). */
export function nightsWon(): number {
  try {
    return Math.max(0, Math.min(NIGHTS.length, Number(localStorage.getItem(KEY)) || 0));
  } catch {
    return 0;
  }
}

export function markWon(n: number) {
  try {
    if (n > nightsWon()) localStorage.setItem(KEY, String(n));
  } catch {
    /* private mode */
  }
}

export const nightByNumber = (n: number) => NIGHTS.find((x) => x.n === n) ?? null;
