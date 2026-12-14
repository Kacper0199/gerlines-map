# ADR-0018: Pack sets hold simplified shapes, the full shape is read where it shows

## Status
Proposed (2026-12-07). Accepted with the merge of pack format 1.5 (FORMAT.md 5.6) into the main line.

## Context
A first visit read 8.0 MB of pack sets (brotli), 91 % of it vertex coordinates, in 14 to 15 parts one after the
other: on Fast 4G every train was drawn only after about 17 s (performance audit of 2026-12-07). At the national zoom
a pixel covers hundreds of metres, so most vertices change nothing on screen. Positions are evaluated by arc length
along the matched shape ([ADR-0001](0001-computed-positions-on-matched-track.md)), and a simplified line is shorter
than the track, so a shape cannot simply be thinned out and measured again.

## Decision
A pack set holds each shape with the vertices that matter at a tolerance of 5 m on the ground and 2 m in height (a
kept segment that replaces several also keeps a chord of at least 97 % of its arc), and every kept vertex keeps the
arc length (M) it has in the full shape. The first, the last and the two vertices around every stop always stay. The
kernel places a point by the share of M between two vertices, so every arc length keeps its meaning: plans, stops,
tunnels and the length are untouched, and only the drawn point moves, by at most the tolerance at every arc length
(the encoder measures the distance at the same arc length at every original vertex, where it is largest). The shape is
marked in the pack (format 1.5, FORMAT.md 5.6); a 1.4 decoder reads the same vertices. Single packs stay full, and
`LIVE_PACK_SET_TOLERANCE_M` sets another ground limit (0.5 to 50 m) or full shapes (0).

The client reads the single pack of a shape from the zoom at which the tolerance would cover a pixel and a half (13.85
at 51 degrees north; 12 on the relief), for the trains in and around the view and at once for the selected train, and
swaps it in under the running train with the arc length, speed and plan unchanged. A change of two pixels or less
glides onto the full shape and never moves the drawn point back along the track; a larger one fades the train out and
in, as any change of shape does. 3D cars wait for the full shape.

## Consequences
### Positive
- 3.05 MB instead of 8.03 MB of sets on a first visit, in 5 parts instead of 14; a set builds in 7.6 s instead of
  23.2 s (base set of the Friday peak of 2026-11-13, 1,991 shapes).
- Motion along the track is identical to the bit; all 29,965 stops of that set come out at identical coordinates, and
  the largest distance to the full shape over 4.9 million probes is 4.9999 m.
- No new path, route or shape epoch; old full sets and new ones are read by the same code.

### Negative
- Two levels of one shape exist in the client, and a close view reads single packs again: about 10 to 25 kB a shape,
  megabytes when a whole hub is in view on the relief.
- A train is a chevron until its full shape has come, also at car zoom. After a jump to another place at close zoom it
  is drawn on the simplified shape, up to the tolerance from its rail, for the one urgent read of its pack, and then
  takes the full shape faded out.
- A shape read in full stays full for the session (three times the vertices, until the store drops it unused); it is
  not swapped back when the view moves out.
- A client built before format 1.5 draws simplified shapes as if they were full and never replaces them: the web
  client is published before, or together with, an engine that writes 1.5.
- A replay repeats its set ids, so sets of an older build must be moved away once ([world runbook](../runbooks/world.md),
  Pack sets after a change of their coding).

### Alternatives considered
- **Measure the simplified line again**: stops and plans would land elsewhere; rejected by ADR-0001.
- **A tighter tolerance near stations**: at zoom 18 to 20 even 1 m is 5 to 21 pixels; only the full shape is right
  there, and stops are exact anyway.
- **Full parts in the background after the simplified ones**: 11 MB instead of 8 MB for every visitor.
- **A crossfade at every swap**: every train in view would blink for a change of under two pixels.

## Date
2026-12-07
