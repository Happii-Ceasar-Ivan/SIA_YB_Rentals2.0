---
name: YB Rental
description: Cars by the day at three Metro Manila branches, with rates posted like a roadside price pylon.
colors:
  asphalt: "#15181c"
  asphalt-panel: "#22262b"
  seam: "#3a3f46"
  pylon-face: "#f4f4f1"
  pylon-face-shade: "#e6e7e2"
  white: "#ffffff"
  ink: "#15181c"
  ink-muted: "#4b525a"
  control-edge: "#7a8078"
  hairline-light: "#cfd2cb"
  on-dark: "#f4f4f1"
  on-dark-muted: "#b9bfc6"
  sodium-amber: "#ffb000"
  amber-unlit: "#8d939a"
  signal-red: "#d7261e"
  signal-red-press: "#b31c15"
  lane-green: "#17703d"
  lane-green-lit: "#3ccf7d"
  problem-ground: "#fbe7e5"
  problem-ink: "#8f1712"
  board-rule: "#2c3137"
  tyre: "#0d0f12"
  glass: "#2f353c"
typography:
  numeral-display:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "2.9rem"
    fontWeight: 700
    lineHeight: 0.9
    letterSpacing: "0.01em"
    fontFeature: "tnum"
  headline:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "clamp(2.2rem, 1.6rem + 2vw, 3rem)"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "0em"
  title:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: "0.01em"
  sign-label:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "1.05rem"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "0.04em"
  field-label:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "0.8rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "0.06em"
  body:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.5
  body-app:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "0.95rem"
    fontWeight: 400
    lineHeight: 1.45
  button-label:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "1.3rem"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "0.05em"
  small:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "0.85rem"
    fontWeight: 400
    lineHeight: 1.4
rounded:
  tag: "3px"
  control: "4px"
  panel: "6px"
  plate: "8px"
spacing:
  s1: "4px"
  s2: "8px"
  s3: "12px"
  s4: "16px"
  s5: "24px"
  s6: "32px"
  s7: "48px"
  s8: "64px"
  s9: "96px"
  s10: "128px"
components:
  button-primary:
    backgroundColor: "{colors.signal-red}"
    textColor: "{colors.white}"
    typography: "{typography.button-label}"
    rounded: "{rounded.control}"
    padding: "14px 16px"
    height: "48px"
  button-primary-hover:
    backgroundColor: "{colors.signal-red-press}"
  button-secondary:
    backgroundColor: "{colors.white}"
    textColor: "{colors.ink}"
    typography: "{typography.sign-label}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
    height: "44px"
  input:
    backgroundColor: "{colors.white}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "9px 10px"
    height: "44px"
  pylon-panel:
    backgroundColor: "{colors.asphalt-panel}"
    textColor: "{colors.on-dark}"
    rounded: "{rounded.panel}"
    padding: "12px 18px"
  pylon-cap:
    backgroundColor: "{colors.pylon-face}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
    padding: "14px"
  plate-number:
    backgroundColor: "{colors.pylon-face}"
    textColor: "{colors.ink}"
    typography: "{typography.sign-label}"
    rounded: "{rounded.tag}"
    padding: "2px 0"
  branch-plate:
    backgroundColor: "{colors.lane-green}"
    textColor: "{colors.white}"
    rounded: "{rounded.plate}"
    padding: "16px 18px"
  nav-gantry:
    backgroundColor: "{colors.asphalt}"
    textColor: "{colors.on-dark-muted}"
    typography: "{typography.sign-label}"
    height: "64px"
  problem-notice:
    backgroundColor: "{colors.problem-ground}"
    textColor: "{colors.problem-ink}"
    rounded: "{rounded.control}"
    padding: "10px 13px"
---

# Design System: YB Rental

Source of truth for both surfaces: the public marketing pages (built with taste-skill) and the app screens (search, booking, account, desk, fleet, admin; built with impeccable). Taken from the chosen proposal `docs/website/design/proposal-cars.html` (D-14, a reference copy lives in `docs/proposal-cars.html` next to this file) and its direction contract `.impeccable/surfaces/docs-website-design-proposal-html.md`. Where the proposal and this file differ, the difference is listed under "Changes from the proposal" at the end, with the reason. The tokens below are implemented as CSS custom properties in `src/styles/tokens.css`: colours keep their names (`--asphalt`), spacing `sN` becomes `--s-N`, radius `name` becomes `--r-name`, typography roles become `--type-<role>-*`. Change this file first, then that one.

## Overview

**Creative North Star: "The Roadside Price Pylon"**

The rate board is the brand. YB Rental posts its prices the way a Metro Manila roadside pylon does: lit numerals on dark panels, readable from a moving car, no fine print. The site refuses the rental category's usual car-photo hero with a search bar laid over it. Instead, the first thing a visitor sees is a tall pylon that says what is rented, at which three branches, for how much, and what lateness costs, and the pylon's bottom panel is the working search. The same object then carries into the app: search results are a lit board, booking is four numbered steps in a fixed margin column, and the branch desk is the same board at higher density.

Two moods share one palette. Marketing pages are the pylon at full scale: big condensed numerals, a road strip with the three fleet cars, generous space. App screens are the same materials at working density: smaller numerals, tighter rows, the steps column always in the same place. Nothing on either surface is decorative for its own sake: amber means "a number you can trust from the server", red means "the one action", green means "free, done, or a branch".

**Key Characteristics:**

- Dark asphalt panels framing light pylon faces; hairline seams and two small bolt dots on each panel.
- Barlow Condensed for every numeral, sign, label and plate; Public Sans for reading and forms.
- Amber lights numbers only; red marks only the primary action; green only means free, done or branch.
- Flat side-profile car drawings of the three fleet models (Vios sedan, Innova MPV, Urvan van) stand in for photos inside the system.
- One signature motion: a price lights up segment by segment when the server's quote arrives.

## Colors

A night-road palette: asphalt and pylon white as the ground, three signal colours each with exactly one meaning.

### Primary

- **Signal Red** (`signal-red`): Find a car, Reserve, Pay, and the one primary action on any app screen. Pressed and hover state is **Signal Red Pressed** (`signal-red-press`). White text on it is 5.0:1. Also the error outline of a problem notice and the "not done" desk check.

### Secondary

- **Sodium Amber** (`sodium-amber`): lit numerals only (daily rates, quote totals, results-board prices), the gantry's bottom rule, the focus ring **on dark surfaces only**, and text selection. On panels it reads 8.3:1 (9.7:1 on asphalt). **Unlit Amber** (`amber-unlit`, 4.9:1 on panels) is the state of a numeral before its quote arrives.

### Tertiary

- **Lane Green** (`lane-green`): branch road-sign plates, completed booking steps, "done" desk checks. White on it is 6.1:1. **Lane Green Lit** (`lane-green-lit`) is the "Free" status dot and word on dark panels (7.6:1).

### Neutral

- **Asphalt** (`asphalt`): nav gantry, the pylon column, dark sections, footer. Also the text colour on light surfaces (`ink`).
- **Asphalt Panel** (`asphalt-panel`): every panel on the pylon, the results board.
- **Seam** (`seam`): panel borders, bolt dots, the unlit step circle, disabled buttons on dark. Decorative only: never the only edge of something you can click.
- **Pylon Face** (`pylon-face`): light surfaces, the pylon cap, plate numbers, the steps body.
- **Pylon Face Shade** (`pylon-face-shade`): page ground behind light content.
- **Ink Muted** (`ink-muted`): secondary text on light (7.2:1 on face).
- **On-dark / On-dark Muted** (`on-dark`, `on-dark-muted`): text on asphalt (muted is 8.2:1 on panels).
- **Control Edge** (`control-edge`): borders of inputs and selects on light surfaces (4.05:1 on white, 3.67:1 on face, 3.26:1 on shade). Secondary buttons use an Ink border instead.
- **Hairline Light** (`hairline-light`): row dividers and container outlines on light. Decorative only.
- **Problem Ground / Problem Ink**: the problem+json notice (7.7:1).
- **Board Rule** (`board-rule`): the 1px line between rows on the dark results board. Decorative only.
- **Tyre / Glass**: fixed fills inside the car drawings.

### Named Rules

**The Three Signals Rule.** Amber is for numbers, red is for the one action and for problems (errors, a missing release check), green is for free, done and branches. A colour never borrows another's meaning: no red headings, no red data, no amber buttons, no green decoration.

**The Two Rings Rule.** The focus ring is Ink on light surfaces (17:1 on face) and Sodium Amber on dark surfaces (8.3:1 on panels). Amber on light is 1.7:1 and fails. The ring colour comes from one variable that dark containers switch.

**The Lit From The Server Rule.** Amber numerals are always values the server sent (rates, quotes, totals, penalties). The browser never computes or rounds a price. A value still loading shows in Unlit Amber, never as a guessed number.

**The No Amber On Light Rule.** Amber on the pylon face is 1.7:1. Amber appears only on asphalt surfaces. On light surfaces, prices are set in Ink.

## Typography

**Display Font:** Barlow Condensed (with Arial Narrow, sans-serif), weights 500, 600, 700
**Body Font:** Public Sans (with system-ui, sans-serif), weights 400, 500, 600

**Character:** A road-sign face for everything you read at a glance (numbers, signs, labels, plates, statuses) and a plain civic sans for everything you read properly (sentences, forms, help). Public Sans has clear numerals and handles Filipino and English names at small sizes.

Both fonts are self-hosted through `next/font` (no request to Google at run time). Tabular numerals (`tnum`) are on for numerals, prices, times, plates and tables (every Barlow Condensed role and every table), not for running prose.

### Hierarchy

- **Numeral Display** (700, 2.9rem marketing / 2.3rem under 960px / 1.6rem on the results board, line-height 0.9): rates, quote totals, board prices. Always amber on asphalt or ink on light.
- **Headline** (700, clamp 2.2rem to 3rem, line-height 1, uppercase, `text-wrap: balance`, max 16ch): section and page headings.
- **Title** (700, 1.5rem, uppercase): card and step headings, branch plate names.
- **Button Label** (700, 1.3rem, uppercase, 0.05em tracking): the red primary button.
- **Sign Label** (600, 1.05rem, uppercase, 0.04em tracking): nav links, class names, steps, statuses, plate numbers.
- **Field Label** (600, 0.8rem, uppercase, 0.06em tracking, Ink Muted): form labels and board column heads.
- **Body** (400, 17px, line-height 1.5, max 62ch): marketing prose. **Body App** (400, 0.95rem) on dense app screens. **Small** (0.85rem): fine print, captions of data, never under 0.78rem.

### Named Rules

**The Sign Face Rule.** Uppercase belongs to Barlow Condensed only, because it is a sign face and signs are set in capitals. Public Sans is never uppercase and never tracked out. Running sentences, error text and help are always sentence case in Public Sans.

**The Short Sign Rule.** Headlines are signs: a plain statement under 10 words, balanced, no single word set in another colour or weight.

## Layout

**Marketing.** The first screen is split two-fifths / three-fifths at 1440: the pylon column on the left (asphalt, full height of the first screen minus the 64px gantry, capped at 980px), the road side on the right (headline, one paragraph, the three branch plates). Below 960px the hero stacks: the pylon cap first, then the search panel, then the rate panels, then the road side. After the hero, the **road strip** runs full width: the three cars in a row over a tarmac band with a dashed amber lane line. Content sections use a 1240px container with 48px side padding (16px under 960px) and 64px vertical padding (48px under 960px). The taste-skill rhythm tokens (`--nav`, `--padt`, `--gut`) take these values for this site: nav 64, gutter 48 / 16.

**App.** One shell for every signed-in screen: the gantry on top, content in a 1240px container. The booking flow always has the steps column on the left (9.5rem wide), same position on every step; under 960px it becomes a horizontal strip above the step body. Staff and admin screens use full-width boards and lists with rows of 44px minimum height.

**Breakpoints.** Checked at 390, 768, 1024 and 1440 (SRS 4.1). The layout changes at 960px (stack) and 640px (single column forms, hidden secondary columns on boards). No horizontal scroll at 390.

**Spacing.** Every margin, gap and padding comes from the spacing scale (4 to 128). Panels in the pylon are 8px apart; that gap is the seam and never grows.

## Elevation & Depth

Flat, tonal layering. Depth comes from dark panels on a darker column and light faces on a shaded ground, separated by 1px seams, not from shadows. Two shadows exist, both small and both tied to a physical object:

### Shadow Vocabulary

- **Button lift** (`box-shadow: 0 2px 6px rgb(21 24 28 / 0.25)`): the red primary button only.
- **Plate mount** (`box-shadow: 0 0 0 1px #17703d, 0 6px 14px rgb(21 24 28 / 0.18)`): branch plates, which sit on the page like a mounted road sign with a 3px white border.

### Named Rules

**The Bolted Panel Rule.** Panels are mounted, not floating: a 1px seam border and two 6px bolt dots in the top corners. No card shadows, no glass, no gradients.

## Shapes

Small, honest radii from real signage: 3px tags and plate numbers, 4px controls and buttons, 6px panels and boards, 8px branch plates (the only "sign" shape, with its white border). Nothing is pill-shaped except status dots and step circles, which are full circles. The car drawings are flat side profiles with no outline on dark and a 1.2px ink outline on light.

## Components

### Buttons

- **Shape:** squared with a slight round (4px).
- **Primary (red):** Signal Red, white Barlow Condensed 700 uppercase, 48px high minimum, Button lift shadow. Hover goes to Signal Red Pressed; press moves it down 1px. One red button per screen, with one exception: the results board (below).
- **Secondary:** white, Ink text, 1px Ink border, Sign Label type, 44px high. Used for Release, Cancel, Back, and every non-primary action.
- **On the results board (the one exception):** each free row is its own choice, so each free row carries a red Reserve (the proposal's board); nothing else on that screen is red; a booked row's button is disabled in Seam with On-dark Muted text and the status says why.
- **Focus:** 3px outline, 2px offset, on every interactive element: Ink on light surfaces, Sodium Amber on dark surfaces (The Two Rings Rule).
- **Disabled:** Seam ground with On-dark Muted text on dark, 45% opacity on light, `cursor: not-allowed`, and the reason shown next to it in words.
- **Busy:** while a request runs, the button keeps its label, shows a small spinner after it, gets `aria-busy="true"` and ignores repeat clicks (the Idempotency-Key still protects a retry).
- **Text:** the verb that happens ("Find a car", "Reserve", "Pay PHP 4,500", "Release"), and the same verb in the confirmation that follows ("Reserved").

### Chips (desk checks and statuses)

- **Desk check:** Barlow 600 0.78rem uppercase, 3px radius, 1px border in the text colour: green "Licence / Paid / Photos" when done, red "Not paid" etc. when missing. The word changes too, so colour is never the only signal.
- **Status:** a 0.6rem dot in the current colour plus the word (Free, Booked, Overdue, Warning, Due).

### Cards / Containers

- **Pylon panel:** Asphalt Panel, 1px Seam border, 6px radius, bolt dots, 12px 18px padding.
- **Pylon cap:** Pylon Face panel at the top of the column with the brand headline.
- **Results board:** Asphalt Panel, 6px radius, rows split by a 1px Board Rule line, column heads in Field Label. Columns: plate, class (with the small car), branch, status, price for your dates, action.
- **Desk list:** light Pylon Face container, Hairline Light row dividers, time in Barlow 700 1.2rem, plate number, checks, Release.

### Inputs / Fields

- **Style:** white, 1px Control Edge border, 4px radius, Public Sans 500 1rem, 44px minimum height, label above in Field Label.
- **Focus:** border goes to Ink plus the focus ring (Ink on light).
- **Disabled / read-only:** Pylon Face Shade ground, Ink Muted text, border stays Control Edge.
- **Error:** the field's border turns Signal Red, the message sits under it in Problem Ink, sentence case, saying what to fix. Server 422 field errors map onto these.
- **Date and time:** native `datetime-local` first (accessible, mobile-native); a custom range picker only in F2 with emil-design-eng.

### Navigation

- **Gantry:** Asphalt bar, 64px high, 4px Sodium Amber bottom rule. Brand mark: "YB" in Asphalt on an amber 3px tag, then "Rental" in Barlow 700 uppercase. Links in Sign Label, On-dark Muted, On-dark on hover, an amber underline for the current page. Under 960px the links move into a menu button; the brand stays.

### Signature: Lit numerals

A price is set one glyph per span. When the quote arrives from the server, the glyphs go from Unlit Amber to Sodium Amber left to right, 90ms apart (120ms colour transition). With reduced motion they light all at once. This is the only motion that repeats in the app.

### Signature: Booking steps

Four steps, always "Car, You, Reserve, Pay", in an Asphalt margin column. Each step shows its number; a done step replaces the number with a check mark on a filled green circle and carries visually hidden text "completed"; the current step has an amber-outlined circle, On-dark text and `aria-current="step"`; later steps have an On-dark Muted outline (3:1 or more) and number. State is never shown by colour alone. The F2 screens map onto them: search, results and vehicle detail are "Car"; sign in, sign up and licence upload are "You"; review and reserve is "Reserve"; payment hand-off and return is "Pay".

### Signature: Overdue hour ladder

The late-return rule (BR2) drawn as rungs: one row per class, six rungs for hours 1 to 6, each rung the running total. Every rung is an Asphalt Panel block with its total as a lit Sodium Amber numeral (they are server numbers); rows are told apart by the class label and its small car drawing, not by colour. The ladder sits on an asphalt band so the amber stays on dark. Rates in the ladder come from the server's rate card, labelled with the date they apply from.

### Signature: Fleet cars

Three flat side-profile drawings, one per class: Economy Sedan (Toyota Vios shape), Family SUV (Toyota Innova shape), Premium Van (Nissan Urvan NV350 shape). They are generic shapes authored for this project, not manufacturer artwork. They live in one SVG sprite (`car-sedan`, `car-suv`, `car-van`, viewBox 0 0 122 46) copied from the proposal. Body colour comes from `--car-body` (Pylon Face on dark, white with an Ink outline on light). Each use has `role="img"` and an `aria-label` naming the class.

### Problem notice

problem+json from the server shown in plain words: a Problem Ground box with a 1px Signal Red border, a bold first sentence saying what happened, then what to do ("Someone just booked this car. YB 0004, the same class at the same branch, is still free for these dates."). `role="alert"` when it appears after an action.

### Loading and empty states

- **Loading:** numerals that are waiting show as Unlit Amber dashes in the same glyph slots (no layout shift); lists show their row frames with Seam-coloured bars, not a spinner over the page.
- **Empty:** one plain sentence saying what is empty and the next action ("No free cars for these dates at Makati. Try other dates or another branch." with the search kept filled in). Never a blank board.

## Do's and Don'ts

### Do:

- **Do** show every price, quote, penalty and availability exactly as the server returned it, in Sodium Amber on asphalt or Ink on light.
- **Do** keep the four booking steps in the same column and position on every booking screen.
- **Do** use the car drawings wherever a class is named in a list or board (hidden under 960px on the board to save space).
- **Do** show each class's daily rate as the server returns it; while it loads, show the numeral in Unlit Amber, and if the call fails say "Rate unavailable, try again" in On-dark Muted (never a made-up number).
- **Do** label stand-in photos and synthetic data (plates are POC seed data) until real ones exist (D-12).
- **Do** keep content readable and usable without JavaScript and with `prefers-reduced-motion: reduce` (every motion off, everything visible).
- **Do** meet WCAG 2.2 AA: 4.5:1 text, 3:1 control edges and focus rings (Ink ring on light, amber ring on dark), 24px minimum targets (44px for our buttons and fields).

### Don't:

- **Don't** put a car photo hero with a search bar over it on the home page.
- **Don't** use red for anything other than the primary action and problems, or amber for anything other than numbers, the focus ring on dark and the gantry rule.
- **Don't** set amber text on light surfaces.
- **Don't** use smooth-scroll libraries (Lenis or similar) or scroll-jacking. GSAP is allowed on marketing pages only, under D-20's conditions; app screens use CSS transitions only.
- **Don't** fade in every section or card on scroll. Marketing pages get the hero load (pylon panels stack in, branch plates swing in), the lit numerals, the cars driving in along the road strip, the ladder climbing once, the fleet blocks rising in once (cars rolling in) and the branch plates swinging in once on /branches; nothing else moves on its own. Policy, FAQ and legal sections never animate in. All of it runs once, transform/opacity only, never on the first screen's largest text, and not at all under reduced motion.
- **Don't** invent testimonials, ratings, fleet counts or rates.
- **Don't** compute totals in the browser, even for display (no "3 × 1,500" maths client-side; the quote lines come from the server).

## Changes from the proposal

| Proposal                                                 | This file                                                                                                    | Why                                                                                                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Input border #b6bbb3                                     | Control Edge #7a8078                                                                                         | #b6bbb3 is 1.95:1 on white; WCAG 2.2 AA needs 3:1 for a control's edge                                                                         |
| `html { scroll-behavior: smooth }` always                | Only inside `@media (prefers-reduced-motion: no-preference)`                                                 | Reduced-motion users                                                                                                                           |
| Nav links hidden under 960px with no replacement         | A menu button under 960px                                                                                    | Navigation must stay reachable on phones                                                                                                       |
| Fonts from Google Fonts CDN                              | Self-hosted with `next/font`                                                                                 | No third-party request; proposal notes already asked for self-hosting                                                                          |
| Ladder and rates written into the page                   | From the server's rate card                                                                                  | The browser never computes prices                                                                                                              |
| Contract palette lane green #1f8a4c                      | #17703d (as the proposal itself uses)                                                                        | 6.1:1 with white text                                                                                                                          |
| Amber focus ring everywhere                              | Ink ring on light, amber ring on dark                                                                        | Amber on white is 1.83:1, on face 1.66:1; WCAG 2.2 AA needs 3:1 (F0 design review)                                                             |
| Ladder rungs amber / orange / red by class               | All rungs asphalt with lit amber totals, rows told apart by label and car                                    | Red is kept for actions and problems; the ladder is data (F0 design review)                                                                    |
| Step circles told apart by colour only                   | Numbers, a check mark and hidden "completed" text                                                            | State must not rely on colour; the Seam circle was 1.68:1 (F0 design review)                                                                   |
| `tnum` on all text                                       | `tnum` on numerals and tables only                                                                           | Tabular figures make running prose look gappy                                                                                                  |
| "Rate on request" for SUV and van                        | Every class shows the server's daily rate (1,500 / 2,500 / 3,500 PHP seed)                                   | B1 answer (2026-12-04): the API returns `daily_rate` for all classes; FR-WEB-002                                                               |
| Motion: hero load, lit numerals, road strip, ladder only | Plus fleet blocks rising in and branch plates swinging in (once each), done with GSAP + ScrollTrigger (D-20) | User 2026-12-05 asked for more motion on the marketing pages and approved these moments; the CSS-only road strip did not play in every browser |
