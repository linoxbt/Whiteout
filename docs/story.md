# Hollowmere: The Night of the Whiteout

The story, levels and characters of the town game, and how each one serves the
hackathon entry.

## 1. Start here: what we are building and why

**The hackathon.** CLAY Hackathon III ("Code Like A Yeti"), hosted by Lofi the Yeti and
the Lofi Foundation. We are entering the track our spec names: *a mini-game featuring
Lofi*. The Lofi team reviews every submission. The official page asks for:

| Required | Optional |
| --- | --- |
| Project title and description ("what it does and why it matters") | Extra docs (README) |
| 1:1 logo | Website ("highly recommended") |
| Public GitHub repository | Package ID, if deployed on chain |
| Demo video, 3 to 5 minutes, YouTube preferred | |

The page says to build with the Sui stack. It publishes no judging rubric, prize table
or track text, so we judge ourselves by three things the Lofi team will care about:

1. **It features Lofi**, and Lofi is the hero, not a skin.
2. **It is fun on a phone in the first minute**, with nothing to install.
3. **It does something only Sui can do**, and the video makes that obvious.

**The main reason the game exists.** Whiteout proves that a hidden-information game
can run on a public chain *with no game master*. Nobody, not the host and not us, can
see where the prizes are. The chain decides where you stand; Seal lets you read only
what is at your feet; a sealed Nautilus enclave hides the treasure; the Move contract
holds the prize and pays it by rule. Half of every forfeited stake funds Lofi
Foundation water wells.

**The rule for this story:** every story element must stand for something real in
that design. If a story beat does not show a player what Sui is doing, it gets cut.
Our spec's biggest named risk is "judges miss the cryptography". The story is how we
fix that.

## 2. The world

**Hollowmere** is a small mountain town under the peaks where Lofi lives. Its houses
are warm, its lamps are always lit, and its wells give clean water all year, because
three **Embers**, old stones that hold the mountain's warmth, sit in its homes.

Once a winter the **Whiteout** comes: a storm that lasts one night and tries to put
out every light. If the lamps die before dawn, the wells freeze until spring.

So before the storm, the town keeps an old promise, **the Elders' Oath**. The elders
take the three Embers into the **Sealed Hall**, a room that locks from inside, and
hide them in three ordinary houses. Then the hall forgets. Not even the elders know
where the Embers went. All that leaves the hall is a set of whispers, one to each
villager, and a seal on every front door that opens only for someone standing on
its step.

Only yetis can move through the Whiteout. So on this one night, the town opens its
doors to them. Lofi comes down from the mountain to find the Embers, carry them to
the **Great Lantern** in the town square, and keep the lights on until dawn. Lofi is
not the only yeti in the snow.

At dawn comes **the Thaw**. Every seal breaks at once, and the whole town sees where
the Embers were, who found them, and that nobody cheated.

### What each story element really is

| In the story | In the build | What a player learns from it |
| --- | --- | --- |
| The Elders' Oath, the Sealed Hall that forgets | The Nautilus enclave deals the map; no human sees it | No game master: even the host can't peek |
| A seal on every door that opens only for whoever stands on its step | Seal releases a tile's key only to the player standing there | You can't cheat by reading ahead |
| "The seal holds" when you tap a far-away door | A refused Seal key request | The demo's proof moment, told as story |
| The town chest in the town hall, with the rules carved on its lid | The Move contract escrows prize and stakes and pays by rule | The prize is real and nobody can take it |
| The town's record book in the archive | Tile ciphertexts on Walrus | Anyone can check the map was fixed before the night |
| Villagers' whispers ("the warmth is strong to the north-east") | Signed clues: warmth and hazard counts in the tile | Clues are true; they come from the sealed deal |
| Gusts of the Whiteout | Blizzards from Sui Random | Storms are random and nobody chooses them |
| Signing the guest book at the town gate | Google login (zkLogin) with sponsored gas | You play with no wallet and no gas |
| Your warmth (entry stake) | The stake | Freezing costs you something |
| The wells | Half of forfeited stakes go to Lofi Foundation wells | Losing still does some good |
| The Thaw at dawn | Game end: every tile opens, the thaw file and the Verify page | Anyone can check the result |

## 3. The characters

All characters are our own. Lofi's look and name are used as the hackathon asks; we
still need the Lofi team's permission for official art (open question Q3 in the spec).

- **Lofi.** The hero. A calm, curious yeti with a scarf, who would rather listen
  than shout. Lofi wins by paying attention: to whispers, to footprints, to the light
  in a window. That is how the game rewards you too.
- **The rival yetis.** Other players in a live hunt; Ava, Bram and Cyra stand in for
  them in practice. They are friendly rivals: the race is the point, not a fight.
- **Elder Maren.** Keeps the Oath. She hides the Embers, then cannot remember where.
  She speaks the opening of every night and the Thaw at dawn.
- **Pip, the lamplighter.** Runs from lamp to lamp all night. Every lamp Pip cannot
  save goes dark, and that is the clock.
- **Odile, at the Café Aurora.** Hot cocoa: the next fall won't freeze you.
- **Bjorn, at the garage.** Fuel for a borrowed car.
- **Hester, at the general store.** Sells lanterns that see a little further.
- **Gus, the plow driver.** Clears the drifts after each gust.
- **The whisperers.** Eight villagers, each holding one piece of the secret: Mira
  saw a strange light, Tomas knows a roof colour, Ines knows where the ice is thin,
  and so on.
- **The Whiteout.** The only villain. It has no face and no voice, just wind, fog
  and the lamps going out.

## 4. The levels

The game is a short story told in nights. Each level is one night in Hollowmere. Each
one adds **one** thing to do and shows **one** piece of the Sui design. Levels 1 to 6
are practice nights: no wallet, nothing at stake. Level 7 is the real thing: a live
hunt with real players and a real prize. Level 8 is dawn.

Every level ends the same way the real game does: a short Thaw that reveals the town
and a line about what was proven ("Nobody knew where the Ember was. Not even us.").

### Prologue: The Storm Comes (about 40 seconds)

*Story.* Dusk. Lofi walks down the mountain path into Hollowmere as the first flakes
fall. In the Sealed Hall, Elder Maren lifts the three Embers; the door locks; a soft
white light. When the door opens, her hands are empty and she smiles: "Even I don't
know now. That's the point." Every front door in town glows for a moment as its seal
sets.

*What you do.* Watch, or tap to skip. Sign the guest book at the gate (Google login,
or play as a guest for practice).

*What it shows.* The map is dealt by something no human can see into: the enclave.

### Level 1: First Light

*Story.* A small Ember, a quiet street. Pip asks Lofi for help before the storm
gets bad.

*What you do.* Walk. Talk to two villagers. Search houses until you find the Ember.
Carry it to the Great Lantern. No rivals, no danger, no clock.

*New thing.* Tap a house at the far end of the street. Its door shows a seal and
Maren's voice says: "The seal holds. Stand at its door." Walk there and it opens.

*What it shows.* Seal: you can read only where you stand. This is the refused key
request the demo needs, made into the first thing every player learns.

*Win.* Light the Great Lantern.

### Level 2: Thin Ice

*Story.* The lake has frozen, but not everywhere. Ines warns Lofi that the ice
"sings" where it is thin.

*What you do.* Cross a part of town with hidden thin ice and deep drifts. Step on one
and you're frozen for a few seconds. Odile's cocoa keeps you warm for one fall.

*New thing.* Hazards and warmth (cocoa).

*What it shows.* Crevasses and ropes in the contract: every hazard was placed in the
sealed deal and can't be moved to trap you.

*Win.* Find the Ember without freezing more than twice.

### Level 3: Whispers

*Story.* The Ember is somewhere among twenty houses. Mira, Tomas and the others each
know one thing.

*What you do.* Talk before you search. Clues point in a direction ("a light to the
north-east, a couple of blocks"), name a roof colour, warn of danger, or rule a house
out. A torn map shows which quarter of town to look in.

*New thing.* Clues are the main skill. A player who listens wins; a player who kicks
in every door loses.

*What it shows.* Clues are signed in the deal, so they are always true. No villager
can lie and no host can plant a false lead.

*Win.* Find the Ember in fewer than five searches.

### Level 4: Borrowed Wheels

*Story.* The Ember is across town and the night is getting colder. Bjorn lends Lofi
a car, if Lofi can find the keys.

*What you do.* Find car keys in a house, step onto a road, and tap a glowing street to
drive there. Fuel runs out; the garage tops it up.

*New thing.* Fast travel along roads, at a cost.

*What it shows.* Every move is a real step on chain; driving is several steps signed
at once, still with no wallet pop-ups.

*Win.* Reach the Ember before Pip loses half the lamps.

### Level 5: Lantern Light

*Story.* The fog is thick. Hester sells a lantern that lets Lofi see a little further
into the snow.

*What you do.* Use the lantern to see dangers around you and make a nearby Ember
glow through the walls.

*New thing.* Seeing further for a short while.

*What it shows.* Goggles in the contract: for ten steps, Seal lets you read the tiles
next to you, not only the one you stand on. The chain, not the app, decides what you
may see.

*Win.* Find the Ember with no falls.

### Level 6: Rivals in the Snow

*Story.* Three other yetis came down the mountain tonight. The town has three
Embers, and the first to light the Great Lantern earns the most.

*What you do.* Race three rival yetis for three ranked Embers. You see their finds
the moment they happen.

*New thing.* Rivals, ranked rewards (first 60%, second 25%, third 15%), and carrying
the Ember home: a find near the square is worth more than a far one, because a rival
can still beat you to the Lantern.

*What it shows.* Ranked relics paid from the town chest (the Move escrow), in the
order the contract records them.

*Win.* Place in the top three.

### Level 7: The Night of the Whiteout (the live hunt)

*Story.* The real storm. Every yeti from the community comes down the mountain at
once. Gusts of the Whiteout sweep through town and block streets until Gus clears
them. Pip runs out of lamps.

*What you do.* Everything you learned, against real players, for a real prize. Join
with Google, pay no gas, put a little warmth (stake) at risk, and race for the three
Embers until the last lamp goes out.

*New thing.* Real players, a real prize in the town chest, random blizzards, and a
stake you lose if you freeze out.

*What it shows.* All of it at once, on mainnet, with no game master. Half of every
forfeited stake goes to Lofi Foundation wells; if nobody finds an Ember, its share of
the pot goes to the wells too.

*Win.* Light the Great Lantern first.

### Level 8: The Thaw (dawn)

*Story.* The sun comes up. Elder Maren opens the Sealed Hall. Every door seal breaks.
The whole town sees where the Embers were, every path every yeti walked, who froze
where, and what went to the wells.

*What you do.* Watch the replay of the night from above. Open the Verify page:
check that the enclave was the published code, that the map on Walrus matches, and
that every payout followed the rules. Share the result.

*What it shows.* Anyone, not only players, can check that the game was fair. This is
the ending of the demo video.

### After the story: every night is a new Hollowmere

Once the story is done, every hunt is a new night in a new town: different streets,
different whispers, different Embers. Optional extras, in order of value:

1. **Seasons.** Winter, the Long Night, the Aurora Festival: the same rules with a
   different look and one twist each (an aurora that lights one Ember's roof for ten
   seconds; a frozen river you can cross only at night).
2. **Elders' Nights.** Hunts open only to Mystic Yeti or $LOFI holders, using the
   allowlist that's already built.
3. **Lofi's journal.** Your yeti keeps a record of nights survived, Embers found and
   wells funded, and earns scarf colours.
4. **Spectator nights.** Anyone can watch the trails live and the Thaw at dawn, so
   a hunt doubles as an event to share on X and Telegram.

## 5. What is built, and what is left

**Built (on `main`, live at whiteout-mauve.vercel.app):**

1. **Lofi is the hero.** The player's yeti is Lofi (knit beanie, pom-pom, Sui-blue
   scarf) in both the live hunt and the practice town. Rivals stay horned yetis in
   their own colours.
2. **The live hunt is Hollowmere.** The on-chain 24 × 24 grid is drawn as the town:
   every tile is a cottage lot, yetis stand on doorsteps where lanes cross, and taps
   on a neighbouring lot are steps. The 2D map stays as a fallback and a toggle.
3. **The seal on every door.** Every sealed door shows a glowing seal. Tapping a far
   door *knocks*: the client asks the Seal key servers for that tile's key, the
   contract's `seal_approve` refuses (the player is not standing there), and Elder
   Maren says "The seal holds. Stand at its door." The side panel records the
   refusal. This is the demo's proof moment, and it is a real key request.
4. **Clues on the doorstep.** Your warmth clue glows on each doorstep you have read,
   cold blue to ember red, with the hazard count beside it. Opened doors show what
   the chain says is inside: thin ice, a lantern, cocoa or an Ember.
5. **Lamps are the clock.** Pip's street lamps go out one by one as the night runs
   down. The Great Lantern in the square lights a flame for every Ember claimed.
6. **The prologue and the Thaw.** Three short pages (the Whiteout, the Sealed Hall,
   Lofi) open the first hunt over an orbiting view of the town. At the Thaw, dawn
   breaks and every door opens row by row from base camp, with a pointer to Verify.
7. **Blizzards** bring a whiteout and drift barriers on the lanes; villagers walk
   the lanes; spectators follow the pack.
8. **On foot in the live hunt.** Lofi walks, runs and jumps between the cottages
   with a chase camera (keys or a touch joystick). Walking onto a glowing doorstep
   next door is the step: it goes to the chain, and the town keeps Lofi on that lot
   until the chain answers and the breather is over. A refused step walks Lofi back.
9. **Practice is an open world.** Free roaming with physics: any car can be driven,
   traffic stops for people instead of driving through them, people dodge, fall and
   get up angry, street furniture gets knocked over, and the Constable chases
   reckless drivers. Villagers give clues; three rival yetis race you.

10. **The story nights (Levels 1 to 6).** `#/town` opens on the story: six nights,
   each with its teller, a checklist of goals (some marked bonus), a win and a fail,
   and an "On Sui" line naming the piece of the design it stands for. Progress is
   saved on the device; any night can be replayed. Night 1 has one Ember near the
   bus stop and no dangers; night 2 adds thin ice (three falls and you lose);
   night 3 is clues only (find it in four searches); night 4 has a 2½-minute clock
   and Bjorn's car keys; night 5 has more ice and the flashlight, with no falls
   allowed; night 6 is the full race against Ava, Bram and Cyra.
11. **Carry the Ember home.** In the story nights an Ember counts when Lofi carries
   it to the Great Lantern by the bus stop, a lit landmark with one flame per Ember.
   A rival can still beat you home. Practice only: on chain, an Ember is claimed the
   moment you reach it.
12. **Knock on a far door.** Tap a house you are not standing at and Elder Maren
   answers: "The seal holds. Stand at its door." It is the practice stand-in for the
   Seal key servers refusing a key for a tile you are not on.

**Left:**

1. **The live testnet check of the far-door knock** (asking the Seal key servers for
   a tile Lofi is not on, against a fresh deal). It waits on Walrus testnet, whose
   public uploaders were down or timing out on 11 and 12 December.
2. **A Hollowmere logo.** The mark is still the "W" from the working name.

## 6. The demo video (3 to 5 minutes)

Record on testnet first, then on the mainnet live hunt.

1. **0:00 to 0:30. Prologue.** Open a hunt for the first time: the three prologue
   pages over the orbiting town. Voice: "Nobody knows where the Embers are. Not the
   elders, not the host, not us."
2. **0:30 to 1:30. First steps, on a phone.** Google login (zkLogin, no gas), pick a
   column, one signature for the reading session. Lofi on the first doorstep: the
   warmth glow and the clue chip. Tap a far door: **"The seal holds. Stand at its
   door."** Show the side panel line: the Seal key servers refused the key. Walk to
   that door with the arrows; it opens. Say plainly: that refusal came from the
   key servers checking the Move contract, not from our app.
3. **1:30 to 3:00. The live hunt.** Two or three players. Rivals' yetis move; a
   blizzard rolls in (whiteout, drift barriers); someone freezes on thin ice (half
   their stake to the wells); an Ember is found: its beam, a flame in the Great
   Lantern, the prize ladder paying out on chain.
4. **3:00 to 4:00. The Thaw.** Dawn: every door opens from base camp up. Open the
   Verify page: the map was fixed before the night (Walrus ciphertext hash, enclave
   attestation). Show the amount that went to the Lofi well fund.
5. **4:00 to 4:30. How it works, one picture.** Enclave deals the map, Seal guards
   each door, Walrus keeps the record book, Move holds the chest, Sui Random drives
   the blizzards, zkLogin and sponsored gas let anyone play. Package ID on screen.

## 7. Things to settle before we submit

- **The name.** Another CLAY III entry on GitHub is also called "whiteout" (a 3D action
  game where Lofi climbs a frozen mountain). We should either keep "Whiteout" with a
  clear subtitle ("Whiteout: The Night of the Whiteout" or "Whiteout: Hollowmere") or
  rename, so the Lofi team doesn't mix the two up.
- **Lofi art.** Permission to use the official Lofi character art (spec Q3). Until
  then, our own yeti in a Lofi-style scarf.
- **The live hunt.** Prize, stake and the well-fund address (spec Q1, Q4, Q5), and a
  date before the 31 December close.
