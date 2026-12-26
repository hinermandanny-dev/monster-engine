# The look, and what "done" means

## Direction (chosen by the owner)
The look of a modern console creature RPG of around 2019: grounded, believable places with clean stylized surfaces. Realistic, not
hyperrealistic. The owner keeps his reference images privately; this is what they show, in words. Match the qualities, not the designs.

**Color and light**
- Saturated and clear. Yellow-green lawns, blue-green to golden trees, orange-tan paths, deep blue skies with bright painted clouds.
- Shadows are never gray or black: they shift toward blue-violet, and dark wood and stone lean plum.
- Distance is stacked in flat, readable bands: near meadow, water, tree line, hills, pale lavender mountains.
- Indoors, a cool violet ambient against small warm pools of lamplight. Dark, but every shape still reads.

**Surfaces**
- Materials are real (wood, brick, tile, bark) but simplified: broad brush-like variation, little fine noise, mostly rough, highlights kept
  for water, glass, metal and eyes. A raw photo scan is wrong; it is repainted by our bake first.
- Anything the camera can come within 3 m of holds at least 512 texels per metre, by its own map or a detail layer (passes 10, 11).
- Short lawn is a rich textured ground with tufts and flowers. Tall grass is a separate thing: dense, bright, moving, with lit tips and a
  clear edge, because it means something to the player. It stands 0.5 to 1 m high and still reads apart from lawn at 50 m
  (passes 11, 16).
- Paths fade into grass with a soft ragged edge. No straight seams.
- Trees are rounded overlapping masses with a readable silhouette and leaf detail at the edges. Each differs in hue.
- Calm water: dark body, long stretched reflections of the banks, fine ripples, a bright sky only at low angles.

**People and creatures**
- Clean forms, matte skin and fur, soft two-step shading that still follows the scene's light, a thin rim, clear eyes. They stand out from
  the world by simplicity and value, not by a glow or a thick outline. Contact shadows always.
- Any outline is at most 1.5 pixels at 1080p (passes 06, 22).
- People are lifelike, not doll-like: adults 6.5 to 7.5 heads tall, the young player 5.5 to 6.5 (pass 22).
- Every creature reads as its own silhouette in solid black at 64 pixels high (our test creatures; owner files are reported, not
  altered) (pass 20).

**Camera**
- Exploring: behind and a little above, wide enough to see where to go, with a composed view at every arrival. Starting values,
  to be tuned in pass 24: 5 to 7 m behind, looking 15 to 30 degrees down, 40 to 50 degrees vertical field of view.
- No person or creature appears or vanishes on screen within 80 m; farther ones fade over at least 0.3 s (passes 16, 22, 23).
- See section "Battles".

## Never a cheap knockoff (the owner's rule, above every line here)
The game must feel like its own finished, expensive game. The critic refuses a pass that reads as an imitation: borrowed layout or
effects with less depth behind them, stock-looking assets, thin or stiff motion, silent or weightless hits, menus without craft.
Matching the reference's qualities is the floor; "close enough" is a failure.

## Battles (chosen by the owner)
A battle is a place, not a menu. It happens where the encounter happened, or in a grand arena for the important ones.
- The resting shot is low and behind the player's trainer, both creatures on the ground ahead, the opponent small at the far side. The
  camera never sits still: slow drifts and orbits while the player thinks, cuts on commands, close-ups for strong moves and faints.
- Arenas are huge: banked crowds that react, floodlights that bloom, big screens, turf with painted lines, sky above.
- Creatures breathe, look at each other, step in, wind up, hit, recoil and recover. The hit lands on a frame, with a pause and a shake.
  Every damaging move shows its cause (wind-up of at least 0.2 s), its travel or contact, and the target's reaction; a contact move
  visibly touches (passes 21, 26).
- Interface: two slim angled plates with name, level and health at opposite corners, and a short stack of large rounded commands at the lower right.
  Crisp type, quick springy motion, and the scene always visible. The drawings, icons and layout details are our own.
- Pace: a normal turn is under eight seconds, and any animation can be sped up or skipped. Battle text runs over the action and never
  waits for a press; the commands are usable within 0.3 s of the turn's end (pass 26).

## The fixed shots
Slice: 1 wide over the lake, noon · 2 the same at golden hour · 3 night with lamps · 4 overcast rain · 5 grass at ground level ·
6 the water's edge · 7 under the trees · 8 a stone cottage against dark foliage.
Later: 9 a kitchen lit by one lamp · 10 the resting battle shot in the wild · 11 the same in an arena · 12 a strong move at its peak.

## A visual pass fails if any of these appear
- a visible primitive, faceted rocks, flat polygon foliage, a billboard seen turning
- a flat-colored surface, visible tiling, stretched texture, or photographic noise
- gray shadows, a single tint over everything, clipped highlights, crushed blacks
- bare ground without clutter and transitions; a straight hard shoreline
- water without reflection, depth color and a shore; a sky without depth
- shimmer, stair-steps, popping, ghosting; detached or swimming shadows; anything that floats
- uniform placement, repeated identical neighbors, no focal point
- feet that slide, a pose that snaps, eyes that look nowhere, two creatures moving in step
- anything a player would read as placeholder (a labelled test creature excepted)

## How it is judged
1. Checks prove it runs and matches its accepted pictures. 2. The critic compares every shot with this file, at full size and in motion.
3. At a gate the owner looks, on his own machines. His no outranks both.
