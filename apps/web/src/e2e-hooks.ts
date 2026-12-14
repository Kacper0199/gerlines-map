/**
 * Whether this build carries the hooks a test uses to step the map's motion clock: a development server, or a build
 * made with `GERLINES_E2E_HOOKS=on` (the end-to-end suite). A production build leaves them out.
 */
export const STEPPING_HOOKS: boolean =
  import.meta.env.DEV || import.meta.env.GERLINES_E2E_HOOKS === true;
