// Content-driven breakpoints shared by Tailwind, tests and documentation.
//
// These are not device names: they describe how much room the CONTENT has.
// Tailwind's default sm/md/lg/xl/2xl values are preserved exactly, so no
// existing utility changes meaning. The extra names describe the real UTech
// layouts: a 768px tablet portrait still gets a drawer, 1024px is where the
// sidebar becomes a column, 1180px is a comfortable laptop, 1440px a desktop
// and 1800px+ a wide display where the dashboard goes full width.
export const BREAKPOINTS = Object.freeze({
  xs: 360,        // small mobile — 320px is still supported via base styles
  sm: 640,        // standard mobile / large phone
  md: 768,        // large mobile / tablet portrait
  lg: 1024,       // tablet landscape / small laptop — sidebar becomes static
  laptop: 1180,   // laptop with room for two-column forms
  xl: 1280,       // desktop
  desktop: 1440,  // large desktop
  '2xl': 1536,    // wide desktop
  wide: 1800,     // ultra-wide: dashboard drops its max-width cap
});

export const BREAKPOINT_LABELS = Object.freeze({
  xs: 'Small mobile',
  sm: 'Standard mobile',
  md: 'Large mobile / tablet portrait',
  lg: 'Tablet landscape',
  laptop: 'Laptop',
  xl: 'Desktop',
  desktop: 'Large desktop',
  '2xl': 'Wide desktop',
  wide: 'Ultra-wide display',
});

// Tailwind expects CSS lengths; keep one source of truth for both.
export const TAILWIND_SCREENS = Object.freeze(
  Object.fromEntries(Object.entries(BREAKPOINTS).map(([key, px]) => [key, `${px}px`])),
);

export default BREAKPOINTS;
