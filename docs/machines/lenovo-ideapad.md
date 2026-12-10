# Lenovo IdeaPad laptop (83K6)

One machine's record: its quirks, the fixes it carries, what is still open,
and the dated checks that go with them. The setup that applies to any Linux
desktop is in `system/README.md`. The laptop-only files in `system/` are
`battery-limit.service`, `kernel-mainline-build.sh`, `pm-trace.conf` and
`pm-trace-resync`; each is covered in its section below.

## Open items

Dates and triggers live inside the sections below, where the reasoning is, and
go stale quietly there. The list is here so opening this file surfaces them.

- **About 2026-12-16** — the laptop runs Ubuntu's own 7.3 kernel
  (`linux-oem-7.3`, booted 2026-12-09) and the self-built 7.2.9 is only a
  boot-menu fallback. After a quiet week of suspends, do the teardown in
  "Mainline kernel (self-built)", "Leaving the self-built kernel".
- **Next time the TV flickers over HDMI** — run the three checks before
  replugging. "External display flicker over HDMI".
- **First time a suspended laptop runs low on battery** — confirm it hibernated
  at 5% rather than dying; untested until then. "Hibernation" in
  `system/README.md`.

## The kernel, for agents

`AGENTS.md` sends agents here. Since 2026-12-09 the laptop runs Ubuntu's
`linux-oem-7.3`, which apt and the automatic security updater keep patched,
so nothing here needs rebuilding. The self-built mainline kernel it replaced
is still installed as a fallback until the teardown in "Mainline kernel
(self-built)"; the sections below describe that arrangement as history.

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
6.18 / 7.1-stable trees. Fixed in the running mainline kernel; on the 7.0
fallback the DKMS module still provides it, because 7.0.y is not a longterm
branch and never received the backport. `git log` has the year of diagnosis if
it is ever needed again.

Two device caveats that survive the fix, both harmless: while charging, s2idle
never reaches the deepest state and the `Delaying suspend by 2.5s` line spams
the log — it scales with charging time, not suspend duration, and self-clears.
And timer/wakealarm wakeups still break the keyboard on some Zen3 models
(`i8042.nopnp` helps there); this 83K6 is unaffected.

**DKMS module** (https://github.com/DanielGibson/amd_pmc-ideapad, at
`~/src/amd_pmc-ideapad/`) is still installed and still needed — but only for
7.0.x. DKMS builds it for every kernel whose headers get installed, mainline
ones included, where it would shadow the fixed in-tree driver and, being
unsigned, get refused by Secure Boot. `kernel-mainline-build.sh` removes it and
refuses to finish otherwise. Check which driver a kernel is using:

```bash
modinfo -k <version> amd_pmc | grep filename   # updates/dkms = out-of-tree
cat /proc/sys/kernel/tainted                   # 0 = nothing out-of-tree loaded
```

**Retire it with the self-built kernel** ("Leaving the self-built kernel"); the older plan was to keep it while 7.0 stayed, and note the MOK keys are
now load-bearing for signing mainline kernels, so they stay regardless:
- `sudo dkms remove amd_pmc/0.0.3 --all`, then `rm -rf ~/src/amd_pmc-ideapad`
- Keep `~/mok.key` / `~/mok.crt` / `~/mok.der` unless self-built kernels are
  also gone

### Display freeze on resume

Resume from s2idle intermittently returns with a dead display (backlight on,
black screen) and then wedges; only a 7-10 second power-off recovers. This is the
reason the machine runs a mainline kernel. **Still open** — it recurred on 7.2.0
on 2026-09-20.

**The failure logs nothing, and that is what locates it.** The failing boot ends
at `PM: suspend entry (s2idle)` with nothing after it. `PM: suspend exit` prints
only once `enter_state()` returns, that is after every device has resumed
(`kernel/power/suspend.c`), so the hang is inside the device-resume phase with
userspace still frozen, and nothing can reach disk from there. `efi_pstore` is
registered and captured nothing, so it is a stall rather than a panic or an oops.
Five of the seven pre-switch failures look exactly like this; the other two had
the cascade below.

**The signature changed between kernels.** On 7.0.x the freeze was preceded by a
`dc_dmub_srv_log_diagnostic_data: DMCUB error` storm with
`mpc2_assert_mpcc_idle_before_connect` warnings (`dcn20_mpc.c:500-502`) and
`optc31_disable_crtc` timeouts. That cascade fired twice, 2026-07-02 and
2026-08-16, each a few minutes before a power-off, and has not fired once on
7.2.0. What 7.2.0 has instead is a quieter failure in the same block, roughly
every other day and twice within seconds of a resume:

```
amdgpu: [drm] REG_WAIT timeout 1us * 100 tries - dcn31_program_compbuf_size line:141
WARNING: .../display/dc/hubbub/dcn31/dcn31_hubbub.c:151
```

Line 141 waits 100us for a detile-buffer resize to take effect; line 151 then
catches `CONFIG_ERROR` on the compbuf write. Zero of these in the last clean
20-day stretch on 7.0.x, nine in the first 15 days on 7.2.0. So 7.2 changed the
shape of the failure rather than removing it.

**Rate, counted from the journal.** Hard power-offs at a suspend boundary:
2026-05-28, 05-30, 07-02, 07-03, 07-19, 08-01 and 08-16 on 7.0.x, then 09-20 on
7.2.0. Seven in 100 days against one in 15 is indistinguishable, and 7.0.x had
already produced quiet stretches of 33 and 20 days, both longer than 7.2.0 has
run in total. Beating 33 quiet days is the bar. (An earlier version of this file
claimed five power-offs in the four weeks before the switch. Those four weeks
hold one; the five span six and a half weeks.)

**`pm_trace` is on**, so the next failure names a device instead of leaving
nothing behind:

```bash
sudo cp ~/dotfiles/system/pm-trace.conf /etc/tmpfiles.d/pm-trace.conf
sudo systemd-tmpfiles --create /etc/tmpfiles.d/pm-trace.conf
sudo install -m 755 ~/dotfiles/system/pm-trace-resync /usr/lib/systemd/system-sleep/
cat /sys/power/pm_trace   # 1
```

Then after a freeze and power-on, read the hash back:

```bash
journalctl -b 0 | grep -iE "Magic number|hash matches"
cat /sys/power/pm_trace_dev_match
```

Several devices can share a hash, so treat the output as a shortlist rather than
an answer. Both kernels support this (`CONFIG_PM_TRACE_RTC=y` in the mainline build
and in Ubuntu's 7.0), and the machine has the legacy `rtc_cmos` the tracer
needs.

**It stops the clock during every sleep.** The kernel measures how long it slept
by comparing RTC readings, and pm_trace overwrites the RTC during resume, so no
sleep time is added: the clock wakes up showing the moment the lid closed, and
`uptime` excludes every sleep. `systemd-timesyncd` does not resync on resume and
polls only about every half hour, so without help the clock stays behind by the
whole sleep for up to that long (19.5 hours, once). `pm-trace-resync` restarts
it on every resume, which puts the clock right within about a minute of the
network coming up. Journal timestamps in that first minute, and the apparent
length of every suspend, are still wrong.

That is the trade, and it is deliberately time-boxed: **take it out once a
failure has been captured**, or by 2026-11-05 if none has:

```bash
sudo rm /etc/tmpfiles.d/pm-trace.conf /usr/lib/systemd/system-sleep/pm-trace-resync
```

then reboot.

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

### Mainline kernel (self-built)

This machine runs a **self-built mainline kernel**, not Ubuntu's. `uname -r`
says a plain version like `7.2.9` where Ubuntu ships `7.0.0-NN`.

Why: the display freeze documented just above. AMD fixed part of it in 7.2-rc7 /
7.1.8. **`7.0.y` is EOL upstream**, so neither 24.04's HWE stack nor 26.04 (which also ships 7.0)
will ever receive it, and Ubuntu's mainline PPA had no amd64 builds for the
fixed versions. Building was the only route. It also brings the `amd_pmc` fix
in-tree, which is why the kernel is untainted again.

**Verdict still open.** Running 7.2 since 2026-09-05, 7.2.9 since 2026-10-09.
The cascade signature is gone, but the freeze itself recurred on 2026-09-20, so
the arrangement is only partly earning its keep. 7.2.0 then ran 19 more days to
the 7.2.9 upgrade without one, and 7.2.1-7.2.9 change nothing in the failing
display block, so the quiet stretch carries across the upgrade. Nothing short of a quiet stretch beating the old
kernel's own 33 days settles it, and another rebuild is not the next step:
"Display freeze on resume" holds the numbers and what is now instrumented.
**Reassess 2026-11-05.** Worth also confirming the Fn media keys survive a long
suspend, since the in-tree driver now does that job instead of the DKMS module.

**Nothing updates it.** `apt` has no repository for the self-built packages —
their only source is the local dpkg status — so it receives no security patches
beyond what each rebuild brings. Ubuntu's own kernel line keeps updating and stays patched as the fallback,
and all userspace packages update normally. The exposure is kernel-local
privilege escalation, which needs an attacker already on the machine; real, but
not the class a laptop behind NAT meets first.

**Rebuild:** `~/dotfiles/system/kernel-mainline-build.sh 7.2.9` — fetches,
verifies against kernel.org's checksums, configures from the running kernel,
builds outside the terminal's cgroup, installs and signs. Roughly 40 minutes,
mostly unattended. GRUB then defaults to the highest version on its own. The
install and signing need sudo, so an agent can only get as far as the build;
re-running the same command in a terminal then skips the build and finishes.

**Check every month or so** whether a newer 7.2.x exists (`https://kernel.org`),
and rebuild if so. Last checked: **2026-10-07**, rebuilt to 7.2.9; 7.3 was at
rc6, so 7.2's end of life (the second trigger below) is a few weeks out.

**A release upgrade to 26.04 does not fire the first trigger:** 26.04 ships the
same 7.0 series (7.0.0-38 at 26.04.1). If doing one anyway, do it on the proper
charger, and answer **no** when it offers to remove obsolete packages, because the
self-built kernel comes from no repository and is on that list. Third-party PPAs
come back disabled and need re-enabling. The root-owned files in `system/` are
not package-owned, so they survive.

**Leaving the self-built kernel (both triggers fired by 2026-12-09).** 7.2
reached end of life, with two flaws fixed in 7.3.6 and 7.3.8 it would never
get, and Ubuntu ships 7.3 on its OEM track (`linux-oem-7.3`, from the
archive's updates and security pockets, signed by Ubuntu). That kernel has
AMD's display fix and the in-tree `amd_pmc`, and was booted 2026-12-09 with a
clean suspend and working Fn keys. The out-of-tree `amd_pmc` DKMS module is
limited to 7.0 kernels (`BUILD_EXCLUSIVE_KERNEL` in its `dkms.conf`), since
apt would otherwise build it over the in-tree driver on every 7.3 update.

Teardown, after a quiet week (about 2026-12-16), each step the owner's to
run:
- `sudo apt remove linux-image-7.2.9 linux-headers-7.2.9`, then
  `rm -rf ~/src/kernel-mainline` (about 40 GB a tree).
- Switch `pm_trace` off as "Display freeze on resume" describes; it was
  time-boxed to 2026-11-05 and makes the clock wrong after each resume.
- Keep `linux-image-generic-hwe-26.04` (7.0) as the second boot entry: it is
  the supported fallback.
- Drop the out-of-tree `amd_pmc` module in the same sitting:
  `sudo dkms remove amd_pmc/0.0.3 --all`, `sudo rm -rf /usr/src/amd_pmc-0.0.3`,
  `rm -rf ~/src/amd_pmc-ideapad`. It only serves the 7.0 fallback, where
  losing it means the Fn media keys can stop after a long suspend until a
  reboot: acceptable for a kernel booted only when 7.3 will not.
- The MOK key files (`~/mok.key`, `.crt`, `.der`) signed the self-built
  kernels; with those gone only the DKMS module needs a key, and DKMS uses
  its own under `/var/lib/shim-signed/mok/`. Remove them then.
- `system/kernel-mainline-build.sh` and the "Auto-Approved Commands" or
  `AGENTS.md` lines about the self-built kernel go in the same change.
- The build booted on 2026-12-09 (7.3.0-1007.7) is based on upstream 7.3.5
  (`cat /proc/version_signature`), so it lacks both fixes, as 7.2.9 and
  Ubuntu's 7.0 did. Ubuntu's CVE tracker does not list this package; the
  fix arrives as a newer build through apt, read the same way.

**The triggers, as they were written:**
- **Ubuntu ships ≥7.1** in the HWE stack or a release upgrade. Then drop back:
  `sudo apt remove 'linux-image-7.2.*' 'linux-headers-7.2.*'`, reboot, confirm the
  display bug stays away on the stock kernel. This is the preferred exit —
  supported kernels get security updates.
- **7.2 goes EOL** (it will, once 7.3 ships — 7.2 is not a longterm branch
  either). Move to the next mainline with the same script, or take the exit
  above if it is available by then.

Each version builds in its own tree under `~/src/kernel-mainline`, about 40 GB
apiece, and a new version never reuses an old one. So a version's tree and
packages can go once that kernel is uninstalled.

### MOK signing key

A Machine Owner Key was enrolled (2026-04-27) to load test modules under Secure
Boot. Key files at `~/mok.key` / `~/mok.crt` — reuse to sign without another
enrollment reboot.

**Now load-bearing:** every self-built kernel is signed with it, or Secure Boot
refuses to boot. Do not delete these while a mainline kernel is installed. A
capsule BIOS flash resets firmware settings and can clear enrolled MOKs, so
re-enrol afterwards before rebooting into a self-built kernel.

### GitHub CLI

`gh` comes from mise (`aqua:cli/cli`, in the machine-local
`~/.config/mise/config.toml`) with `expiring_credentials` enabled: the
token sits in plain text in `hosts.yml`, so it is the kind that expires
within hours and refreshes itself (login of 2026-12-07; the refresh token
lasts six months). Nothing here caches `gh auth token`, which is the one
thing an expiring token breaks.
