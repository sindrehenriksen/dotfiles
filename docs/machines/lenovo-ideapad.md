# Lenovo IdeaPad laptop (83K6)

One machine's record: its quirks, the fixes it carries, what is still open,
and the dated checks that go with them. The setup that applies to any Linux
desktop is in `system/README.md`. The one laptop-only file in `system/` is
`battery-limit.service`, covered below.

## Open items

Dates and triggers live inside the sections below, where the reasoning is, and
go stale quietly there. The list is here so opening this file surfaces them.

- **Next time the TV flickers over HDMI** — run the three checks before
  replugging. "External display flicker over HDMI".
- **First time a suspended laptop runs low on battery** — confirm it hibernated
  at 5% rather than dying; untested until then. "Hibernation" in
  `system/README.md`.

## The kernel

The laptop runs Ubuntu's OEM kernel, `linux-oem-7.3`, from the archive's
updates and security pockets and signed by Ubuntu, so apt and the automatic
security updater keep it patched. The second boot entry is
`linux-image-generic-hwe-26.04` (7.0), the supported fallback.

**Why the OEM track:** the display freeze below. AMD fixed part of it in
7.2-rc7 / 7.1.8, and `7.0.y` is EOL upstream, so neither 24.04's HWE stack nor
26.04 (which also ships 7.0) will ever receive it. The OEM 7.3 kernel carries
that fix and the in-tree `amd_pmc` fix for the Fn keys. Until 2026-12 the
machine ran a self-built mainline kernel to get the same fixes; `git log` has
its build script.

**What the 7.0 fallback lacks:** both fixes. On it the Fn media keys can stop
after a long suspend until a reboot, which is acceptable for a kernel booted
only when 7.3 will not.

**The booted build lags upstream.** 7.3.0-1007.7 is based on upstream 7.3.5
(`cat /proc/version_signature`), so it lacks two flaws fixed in 7.3.6 and
7.3.8. Ubuntu's CVE tracker does not list this package; the fixes arrive as a
newer build through apt, read the same way.

## Quirks and history

### Battery conservation mode (`battery-limit.service`)

Caps charge at ~80% via ideapad_acpi driver.

```bash
sudo cp ~/dotfiles/system/battery-limit.service /etc/systemd/system/
sudo systemctl enable --now battery-limit.service
```

### Lid close

Lid-close suspend is inconsistent due to Modern Standby (s2idle) firmware
on some Lenovo Ryzen models. Use the power button to suspend instead.

### Fn media keys stop working after long suspend

After s2idle resumes past roughly 15 minutes, all Fn media keys
(brightness, volume, mic-mute, airplane) stop emitting events. The EC
forwards raw scancodes to i8042 instead of translating them to media
keycodes, so `KEY_F1..F12` appear on the AT keyboard where
`KEY_VOLUMEUP` etc. should. `/dev/input/event6` ("Ideapad extra
buttons") goes silent.

Only a reboot resolves a broken state. The same EC race also killed the internal
keyboard outright on resume; a `system-sleep` hook that re-scanned the i8042
controller carried that until the real fix landed, and `git log` has it.

Upstream bug: https://bugzilla.kernel.org/show_bug.cgi?id=221383 — reported and
tested from this machine, merged 2026-07-25 and backported to the 6.6 / 6.12 /
6.18 / 7.1-stable trees. Fixed in the running OEM 7.3 kernel. The 7.0 fallback
lacks it, because 7.0.y is not a longterm branch and never received the
backport.

Two device caveats that survive the fix, both harmless: while charging, s2idle
never reaches the deepest state and the `Delaying suspend by 2.5s` line spams
the log — it scales with charging time, not suspend duration, and self-clears.
And timer/wakealarm wakeups still break the keyboard on some Zen3 models
(`i8042.nopnp` helps there); this 83K6 is unaffected.

### Display freeze on resume

Resume from s2idle intermittently returns with a dead display (backlight on,
black screen) and then wedges; only a 7-10 second power-off recovers. This is
why the machine runs a 7.3 kernel. Last recorded on 2026-09-20, on 7.2.0.

**The failure logs nothing, and that is what locates it.** The failing boot ends
at `PM: suspend entry (s2idle)` with nothing after it. `PM: suspend exit` prints
only once `enter_state()` returns, that is after every device has resumed
(`kernel/power/suspend.c`), so the hang is inside the device-resume phase with
userspace still frozen, and nothing can reach disk from there. `efi_pstore` is
registered and captured nothing, so it is a stall rather than a panic or an oops.

**The signature changed between kernels.** On 7.0.x the freeze was preceded by a
`dc_dmub_srv_log_diagnostic_data: DMCUB error` storm with
`mpc2_assert_mpcc_idle_before_connect` warnings (`dcn20_mpc.c:500-502`) and
`optc31_disable_crtc` timeouts. On 7.2 that cascade never fired; what came
instead was a quieter failure in the same block, roughly every other day and
twice within seconds of a resume:

```
amdgpu: [drm] REG_WAIT timeout 1us * 100 tries - dcn31_program_compbuf_size line:141
WARNING: .../display/dc/hubbub/dcn31/dcn31_hubbub.c:151
```

Line 141 waits 100us for a detile-buffer resize to take effect; line 151 then
catches `CONFIG_ERROR` on the compbuf write. So AMD's fix changed the shape of
the failure rather than removing it.

**Rate, counted from the journal.** Hard power-offs at a suspend boundary:
2026-05-28, 05-30, 07-02, 07-03, 07-19, 08-01 and 08-16 on 7.0.x, then 09-20 on
7.2.0. 7.0.x had already produced quiet stretches of 33 and 20 days, so a quiet
stretch beating 33 days is the bar for calling any kernel a fix.

**`pm_trace` is off.** It can name the device that hangs (`CONFIG_PM_TRACE_RTC=y`
in Ubuntu's kernels, and the machine has the legacy `rtc_cmos` it needs), and it
ran from 2026-09 to 2026-12 without catching a failure. It stays off because it
stops the clock during every sleep: it overwrites the RTC the kernel measures
sleep with, so the clock wakes showing the moment the lid closed. `git log` has
the setup, which also resynced the clock on resume.

**Ruled out:** PSR. The panel reports `eDP-1: PSR support 0`, so panel self
refresh is already disabled and `amdgpu.dcdebugmask=0x10` would be a no-op.

**Nothing is filed upstream.** AMD's advice on bug 221383 was that this belongs
in a report of its own, and "resume hangs, no log, no stack" is not something a
maintainer can act on. A `pm_trace` device name is what would make it filable.

### External display flicker over HDMI (open)

The TV (2018 Samsung 55", HDMI 2.0, reached through an AV receiver) sometimes
flickers when plugged into the laptop's own HDMI port: steady on/off blanking,
or grey noise with the desktop showing clearly for a tenth of a second.
**Replugging until the link comes up clean is the workaround**; once clean it
holds, at 4K 60 Hz included.

Cause not found. What 2026-12-06 established:

- **Each plug-in rolls the dice.** The pattern differs per replug, and one
  replug cleared it with nothing else changed.
- **The kernel sees no difference** between a flickering link and a clean one:
  connector connected and enabled, same mode, no HDMI, link or underrun errors.
  The `pstate TEST_DEBUG_DATA` lines appear on every hotplug and mode switch,
  good or bad.
- **Ruled out:** signal rate (it also flickered at 1080p 30 Hz), the cable (two
  tried, both fine with consoles), the charger (on battery), VRR (off, and the
  TV advertises none), plug angle (wiggling changed nothing).
- **Not yet separated:** the laptop's HDMI output against the receiver's
  handling of it.

Next time it flickers, before replugging:

1. Capture the link state, to compare with the clean baseline below:
   `sudo sh -c 'grep -r . /sys/kernel/debug/dri/1/HDMI-A-1/'`. Clean, it reads
   `output_bpc: Maximum: 12`, HDCP 1.4 and 2.2, `force_yuv420_output: 0`.
2. Plug straight into the TV once, bypassing the receiver.
3. Reboot with the TV connected and watch it at the GRUB menu, where the Linux
   driver is not loaded yet. Flicker there means hardware.

**No sound from the receiver with a clean picture** happened the same day,
with the laptop demonstrably streaming stereo to the right HDMI output. Changing
Settings > Sound > Configuration from Digital Stereo to Digital Surround 5.1
brought it back. Whether the receiver needs 5.1 from this source, or the switch
only restarted the audio stream, is untested: switch back to Stereo to find out.

### USB-C link resets with the Samsung ultrawide (open)

A different failure from the HDMI one, and this one the kernel does log: the
whole USB-C connection to the C34H89x drops and renegotiates, the monitor's USB
hub and charging included, so the picture cuts out with it.

- **First seen October 2026.** Replugging or flipping the plug restored it. A
  marginal cable or connector was the likely cause, never confirmed.
- **2026-12-06, cable untouched:** four resets in 36 seconds right after
  plugging in (`usb 6-1: USB disconnect` then re-enumeration, about every ten
  seconds), then stable. Charging sat at 15 W (5 V, 3 A in
  `/sys/class/power_supply/ucsi-source-psy-*`) with no higher level agreed.
- **The cable was replaced after October** and it happens less, but still
  occasionally, so the cable was part of it and is not all of it. The laptop
  has one USB-C port, so there is no second port to compare against: what
  remains is the laptop's port or its power-delivery controller, or the
  monitor's.
- **Charging stays at 15 W even when the picture is stable**, so the power
  negotiation is failing either way. A failed negotiation resets the whole
  link, which would explain the drops; that is an inference.
- **No firmware fix is known.** `fwupdmgr` offers nothing for BIOS QBCN29WW
  (2026-01-15). Lenovo has a newer QBCN32WW
  (`https://download.lenovo.com/consumer/mobiles/qbcn32ww.txt`), whose notes
  name no USB-C or charging fix; the nearest line is "Optimize UsbPort code
  related logic". It ships only as a Windows flasher.

To see whether it is happening:
`journalctl -k -b -g "USB disconnect" --since "-10 min"`.

### GitHub CLI

`gh` comes from mise (`aqua:cli/cli`, in the machine-local
`~/.config/mise/config.toml`) with `expiring_credentials` enabled: the
token sits in plain text in `hosts.yml`, so it is the kind that expires
within hours and refreshes itself (login of 2026-12-07; the refresh token
lasts six months). Nothing here caches `gh auth token`, which is the one
thing an expiring token breaks.
