# Pass 7: light-shadows

## Mission
Shadows that stay still, soft and grounded.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- Stable cascades, blended, with the far ones cached
- Contact-hardening filter near, cheap filter far
- Contact shadows in screen space on Full; an equivalent grounding on Core
- Alpha-tested foliage casters that do not shimmer
- Many local lights: clusters, spot and point shadows in an atlas with budgets
- Bias that works on grass, cloth and bricks alike
- Colored shade: shadow is a hue shift, never gray

## Where it gets hard
- Shimmer when the sun moves slowly all day
- Thin objects and grazing angles

## Finished means
- A slow camera and a slow sun show no crawling edge, measured between frames
- No light leaks through a closed room
