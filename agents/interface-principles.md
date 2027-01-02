# Interface principles

Working principles for what people see and touch, across any project,
personal or work. Read them when building or judging something people
see. The rest, on deciding, code, tests and docs, are in
`principles.md` beside this file; its "The outward surface is product;
keep it pivotable" and "People decide over what is theirs" bear on
interfaces too.

Every example is a real incident from one of our own projects, unnamed
since this repo is public and those projects aren't. A workspace may add
its own layer of principles on top.

## Layout, text and colour

### Where a thing appears is part of what it says

Screen position carries meaning before anyone reads a word. The bottom
of a phone screen is the thumb's home: reachable, and for that reason
the worst place for anything that appears without warning, since a
prompt that turns up under the thumb gets tapped by accident. So offers
belong high, away from the thumb's path, where they are read rather than
hit; the reachable zone is for controls the reader goes looking for. One
app put "new articles" and "new version" above the nav, then moved them:
both reload the view, so a mistap costs the reading position the rest of
the app works to protect. It is also a matter of coherence: one class of
message has one place. Three status messages in three different corners
is accretion, not design.

### The content starts high, and explains itself

A screen is opened for its content (the chart, the list), so what stands
above it is paid for on every visit. On a phone the content starts within
the top third, counted from the top of the screen. Titles, status and
filters share rows, and what is rarely changed goes behind one control.
Marks beside the data don't shrink the data. Under it, a note stays only
if the reader would misread the figure without it, now, with what is
shown; how something is worked out goes behind a tap.

Each round adds its own field and its own footnote, all of them
reasonable, and one app's statistics page ended with its chart starting
43 % down and nine notes below. So every addition asks how the whole
screen would be arranged if it were drawn today with the new part in it,
and the answer may be that it stands well as it is. A finding that
something is unclear is first answered by a clearer drawing or label,
then by a sentence.

### A block of text says one thing first

Decide what the reader opens a block of facts for (a card, a header)
and make that its one prominent line; the rest is subordinate, grouped
by what belongs together, on one left edge, in at most three sizes and
two greys. Every line earns its place, and no word repeats what the
heading already says. Then fit the longest real content at the
reader's own text size (check 20 px): whole figures wrap, no separator
ends a line, and a 44 px tap target stays out of the line height.

### What an AI made is marked where it is seen

Text an AI wrote, and things an assistant added for the user, are
marked where they are seen, quietly and the same way everywhere. What
the product worked out itself is not: a chart an assistant asked for is
still the product's own figures. The mark tells people what to check and
who to ask, and for text published to inform the public it can be a
legal duty as well.

### Sideways scrolling is deliberate, and shows itself

A row scrolls sideways only on purpose, for a short run of like
things, and its content shows it: the last item runs off the edge.
That cut is the cue, so the row draws no scroll bar, which appears
only once the finger is moving and reports a length that should not
matter on a row that short. A row long enough to need one is an
exception, argued for where it is built.

### Categorical colours are measured, not picked

Colours that tell categories apart start from a tested palette
(Okabe–Ito, Paul Tol, ColorBrewer), and every pair that can touch is
measured under normal and colour-blind vision, in light and dark, and
held by a test. Related categories share a hue and differ clearly in
lightness; past a few hues, a label carries identity and colour is a cue.

## Motion and waits

### Motion has to earn its place

Animation is a cost by default and a benefit only sometimes. Animate
what the user's own gesture drives (a card following the finger, a list
following the pull) and leave alone what the system does on its own. One
project learned this twice on one screen: a move animation on a list
whose order is deliberately frozen had nothing to animate, and the
cross-fade under it laid outgoing text over incoming on every category
switch, which reads as ghosting. Both were removed. Unintended motion is
the same defect: content that shifts a few pixels after paint, because a
scroll restore or a measurement lands a frame late, is a bug, and not one
to smooth over with a transition. The cheap test: if the user didn't
move it, it shouldn't move.

Fast and smooth outranks fancy, always. An agent can assert that a class
is absent or that a scroll offset holds steady, but whether a transition
*feels* right is a human judgement on a real device, so every bit of
fanciness turns automatable verification into a manual testing round.

### A wait shows that it is working

A wait the user started shows that it is live, in the place the
result will land, and goes the moment the result arrives. A spinner is
often enough; a few words naming the step help when the wait is long
or has stages worth seeing, never a percentage the work cannot honestly
compute. This is the exception to "Motion has to earn its place": the
user's tap started the work, so the sign is a consequence of their
gesture.

The longer the wait, the more it says. Under a second it shows nothing,
since a flash reads as a glitch. After that, grey shapes where the
layout is known, or one spinner where it isn't. From about three
seconds it says that it is still loading, or how far it has come when
that can be measured, and a long task moves to the background so the
user can go on. When loading fails, an error takes the indicator's
place. Where the project has guidance of its own on this, that wins.

### What is under the finger holds still

Text that changes while someone drags, steps or picks keeps its size: the
longest real value decides how many lines are set aside, and a missing
one leaves its place empty. Otherwise one longer date wraps, and the
chart moves under the finger that is reading it.

## Choices

### Change a thing where you see it

What a screen shows can often be changed right where it is shown. If a
chart shows pace, a tap on the word "Pace" can let people pick heart rate
instead. A filter only decides what is included, so people don't look
there to change what they are looking at. Something small shows that it
can be tapped.

When a number comes in two versions, such as a price with and without
tax, a tap can switch between them in the same spot, instead of showing
both.

In a list, each item is shown the way people recognize it: a route by its
shape on a map, a photo by the picture.

These are options to consider, not the answer every time: what is right
depends on the screen and on what people come to it for.

### A user's "no" stays theirs to take back

Anything a user turns off (a "don't show again", a stopped
suggestion) can be turned back on later from one place, usually
Settings. An Undo toast catches a mis-tap, not a change of mind weeks
later.

### A pick that can be empty is undone where it was made

If nothing picked is allowed, tapping the picked item again unpicks
it and restores what was there before. If a pick is required, a
second tap does nothing.

## Devices

### Time follows the user

"Now" and "today" follow the device's time zone, never a zone pinned
in the code, which is wrong for anyone who lives or travels elsewhere.
Times are written in the device's 12- or 24-hour clock where the app
can read it, as a native app can. A web app can't read iOS's switch, so
it writes the clock its language uses, or one the user picks in the
app, rather than a guess that disagrees with the native time fields
beside it.

### Support the surfaces you can actually test

Every distribution surface (browser tab, installed PWA, native store
build, and equally an SDK, a public endpoint, a supported OS version)
multiplies the matrix that has to be verified, and the matrix always
outgrows the testing capacity behind it. So decide which are supported
and which are best-effort, write it down, and scope features to the
surface they serve rather than shipping them everywhere by default: an
in-app update prompt earns its place on a web build and becomes
redundant the moment an app store owns updates. Unsupported is a fine
answer; untested-but-implied is not.
