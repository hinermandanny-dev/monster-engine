# Pass 25: battle-rules

## Mission
A complete, deep and exact battle engine, without a single picture.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- Data for species, moves, types, abilities and items, with validation that names the bad line
- Stats, growth, damage, accuracy, priority, turn order, statuses, stages, weather and terrain effects
- Single and double battles
- Abilities and items through one ordered hook system, no special cases scattered about
- An event stream that is the only output, and exact replays
- Opponents: simple, skilled, and a planner that looks ahead under a time limit, each with a personality
- Balance tools: thousands of simulated battles, reports on what dominates

## Where it gets hard
- The order in which effects resolve: write the rulebook first, then the code
- Our own rulebook, numbers and names

## Finished means
- A million fuzzed battles end legally
- A replay of any battle gives the identical event stream
- The rulebook's examples are the tests
