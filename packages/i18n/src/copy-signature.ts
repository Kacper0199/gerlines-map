import type { Locale } from "./locale.ts";
import { m } from "./paraglide/messages.js";

/** The camera of Follow: its views, the steering help of the card and its two switches. */
function createCameraCopy(locale: Locale) {
  const o = { locale };
  return {
    viewLabel: m.camera_view_label({}, o),
    views: {
      behind: m.camera_view_behind({}, o),
      around: m.camera_view_around({}, o),
      north: m.camera_view_north({}, o),
    },
    helpLabel: m.camera_help_label({}, o),
    help: {
      distance: m.camera_help_distance({}, o),
      distanceHow: m.camera_help_distance_how({}, o),
      distanceTouch: m.camera_help_distance_touch({}, o),
      turn: m.camera_help_turn({}, o),
      turnMac: m.camera_help_turn_mac({}, o),
      turnOther: m.camera_help_turn_other({}, o),
      turnTouch: m.camera_help_turn_touch({}, o),
      views: m.camera_help_views({}, o),
      viewsHow: m.camera_help_views_how({}, o),
      end: m.camera_help_end({}, o),
      endHow: m.camera_help_end_how({}, o),
    },
    aroundDefault: m.camera_around_default({}, o),
    autoFollow: m.camera_auto_follow({}, o),
    autoFollowHint: m.camera_auto_follow_hint({}, o),
    privacyView: m.camera_privacy_view({}, o),
    privacyAuto: m.camera_privacy_auto({}, o),
  };
}

export function createSignatureCopy(locale: Locale) {
  const o = { locale };
  return {
    tilt: m.signature_tilt({}, o),
    privacyStorage: m.signature_privacy_storage({}, o),
    camera: createCameraCopy(locale),
  };
}

export type SignatureCopy = ReturnType<typeof createSignatureCopy>;
export type CameraCopy = SignatureCopy["camera"];

const cache = new Map<Locale, SignatureCopy>();

export function signatureCopyFor(locale: Locale): SignatureCopy {
  let copy = cache.get(locale);
  if (copy === undefined) {
    copy = createSignatureCopy(locale);
    cache.set(locale, copy);
  }
  return copy;
}
