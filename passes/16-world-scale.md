# Pass 16: world-scale

## Mission
Slice quality out to the horizon.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- Culling with occlusion on Full, an efficient equivalent on Core
- Grass, bushes and forests at distance; baked impostors with correct light and soft transitions
- Far terrain, tree lines and hills in the flat readable bands of the art bar
- Merged far meshes for towns
- Memory and streaming budgets per zone
- Density that adapts to the machine without changing what the player can see or do

## Where it gets hard
- Transitions between mesh and impostor under temporal antialiasing

## Finished means
- The same view at 10, 100 and 1000 meters keeps its character
- A run across the zone keeps memory flat for 30 minutes
