// The device's 12- or 24-hour clock, as macOS's own menu bar shows it: the
// "24-hour time" switch in System Settings writes AppleICUForce24HourTime or
// AppleICUForce12HourTime when it departs from the region's convention, and
// otherwise the region decides. The system locale carries the region as
// `@rg=` (en_US@rg=nozzzz), which Chromium's ICU ignores for the hour
// cycle, so the page asked for its own locale's clock got 12 hours where the
// Mac shows 24. `language` is the first preferred language (en-US), `region`
// the system's country code (NO). 'h23' or 'h12', for Intl's hourCycle.
export function hourCycle({ force24 = false, force12 = false, language = 'en', region = '' } = {}) {
  if (force24) return 'h23';
  if (force12) return 'h12';
  const base = String(language).split(/[-_]/)[0] || 'en';
  try {
    return new Intl.DateTimeFormat(region ? `${base}-${region}` : base, { hour: 'numeric' }).resolvedOptions().hourCycle === 'h23' ? 'h23' : 'h12';
  } catch {
    return 'h23';
  }
}
