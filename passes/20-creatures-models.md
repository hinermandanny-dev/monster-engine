# Pass 20: creatures-models

## Mission
Bring supplied 3D models in properly.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- A strict importer for glTF with a report in plain words of everything wrong or missing
- The bake: influences, clip compression, detail levels, bounds, material remap to our shading
- Skinning on both backends, compared
- Morph targets, material animation for eyes and mouths
- Color variants as data
- A viewer page: drop in a file, see it lit in all conditions with every clip
- An original test creature and a test biped of our own, rigged and animated, used by every test

## Where it gets hard
- Files from many sources differ in scale, axes, skeleton names and texture tricks
- Compression that does not make feet tremble

## Finished means
- Ten deliberately faulty files each get the right message
- Both backends draw the same pose within a pixel
