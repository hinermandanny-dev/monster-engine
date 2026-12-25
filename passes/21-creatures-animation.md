# Pass 21: creatures-animation

## Mission
Animation that feels alive.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- Blend spaces, additive layers, masks, root motion, sync by phase
- State machine with interrupts and events, as data
- Feet on slopes and stairs, look-at, reach
- Springs for ears, tails, hair and cloth, stable at any frame rate
- Breathing, blinking, idle variety, weight shift
- Fallback chains for missing clips
- Hit pause, squash, flinch, faint, recall and entrance effects

## Where it gets hard
- Transitions out of any state at any moment
- Many creatures at once on the low machine: update rate by distance without visible steps

## Finished means
- Foot slide under a stated number of millimeters on flat ground, slopes and turns
- A random walk through all states for an hour never snaps or breaks
