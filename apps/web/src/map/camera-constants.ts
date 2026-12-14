/** Where the camera tilts to on a selection: steep enough to read depth, shallow enough to keep the horizon off screen. */
export const SELECT_PITCH = 55;
/** The map's pitch limit while a selection holds the tilt (MapLibre allows 60). */
export const TILT_MAX_PITCH = 60;
/** A selection closes in to at least this zoom: chevrons are full size and a few kilometres of route show on both sides. */
export const SELECT_MIN_ZOOM = 11.5;
/** Follow chases the train from this zoom: its cars are about 18 px wide, so the model reads as a train with windows and doors. */
export const FOLLOW_ZOOM = 18.2;
/** The closest Follow comes, on the flat vector styles; the map's own limit is lifted to this while it is on. */
export const FOLLOW_MAX_ZOOM = 20;
/** The closest Follow comes on Satellite, whose imagery ends at zoom 17. */
export const FOLLOW_MAX_ZOOM_SATELLITE = 19;
/** The closest Follow comes on the 3D relief, or to a train that is not drawn as cars. */
export const FOLLOW_MAX_ZOOM_COARSE = 18.5;
/** The furthest Follow stands back when the visitor zooms out. */
export const FOLLOW_MIN_ZOOM = 8;
/** The pitch Follow looks at the train with. */
export const FOLLOW_PITCH = 60;
/** The flattest a tilt by hand makes Follow. */
export const FOLLOW_MIN_PITCH = 30;
/**
 * Follow stands this far round from straight behind the train, so the side of the cars shows and the track ahead
 * runs up and to the left, away from the rest of the train.
 */
export const FOLLOW_ORBIT_DEG = 15;
/** Follow centres at most this far behind the head: a long train is framed from its first cars, not its middle. */
export const FOLLOW_ANCHOR_MAX_M = 90;
/**
 * Around circles the train at this many degrees a second in compass terms, whatever the track does, and weighted by
 * where the camera stands: half as much again from behind the train and half as fast in front of it, so the camera
 * lingers over the nose. A turn takes about 139 s.
 */
export const AROUND_DEG_PER_S = 3;
export const AROUND_FRONT_WEIGHT = 0.5;
/** Around looks down at this pitch and breathes around it, and around its zoom, with periods that share no small multiple. */
export const AROUND_PITCH = 56;
export const AROUND_PITCH_SWING = 4;
export const AROUND_PITCH_PERIOD_S = 53;
export const AROUND_ZOOM_SWING = 0.12;
export const AROUND_ZOOM_PERIOD_S = 37;
/** The circle waits this long after a turn or a tilt by hand and then goes on in the hand's direction. */
export const AROUND_HOLD_MS = 1200;
/** Around frames the first 60 to 80 m of the train, between these zooms: close enough to read the nose of a long train. */
export const AROUND_MIN_ZOOM = 18.4;
export const AROUND_MAX_ZOOM = 19.6;
export const AROUND_FRAMED_MIN_M = 60;
export const AROUND_FRAMED_MAX_M = 80;
/** Around turns about a point at most this far behind the head: the middle of the first car. */
export const AROUND_PIVOT_MAX_M = 25;
/** The free map area less this margin on each side is the frame the head of a followed train stays in. */
export const FRAME_MARGIN_PX = 48;
/** The margin never takes more than this share of a side of the free map area. */
export const FRAME_MARGIN_SHARE = 0.2;
