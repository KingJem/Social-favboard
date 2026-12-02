# Social Favboard · Favorites Board

[简体中文](README.md) | **English**

**Control your saved videos on a 2D plane** — bulk-import your favorites from Douyin (likes / collections), Bilibili favorites folders and Xiaohongshu (collected / liked) onto an Obsidian Canvas board, each item becoming a card that carries its cover, title, author, duration and original link. Reposition, categorize and group them the way you would arrange physical photos on a desk, then assemble them into a video mind map.

**No manual link-by-link copying.** The favorites list is captured directly from the page as you scroll, and every entry is rendered as a visual card — cover plus metadata.

The board holds **cover cards**, not a list of URLs. Position and connections are entirely yours: any two videos can be linked regardless of topic, and each connection extends the network.

**No transcription.** The wall of covers is the content itself — an image recalls why you saved it faster than a title ever will. That is why I avoid calling this a knowledge base: it is an inspiration wall, a board of raw material.

If you would rather not sort anything by hand, the plugin groups cards by keyword rule, and an optional Skill delegates semantic layout to an AI agent (both optional — see "Classification" and "Skill" below).

**How it compares to a video-to-text knowledge base**

|  | A typical video-to-text knowledge base | Social Favboard board |
| --- | --- | --- |
| What gets stored | The transcript | A card: cover + text metadata |
| Retrieval | Read titles, search keywords | Recognize the image at a glance |
| Organization | Folders and tags | Place it where it belongs / AI keyword grouping |
| Browsing | Linear, top to bottom | A 2D plane — any two cards can be linked |
| Return visit a month later | Rarely | The whole wall in view; one glance restores the context |

**What you get**

| | |
| --- | --- |
| **Platforms** | Douyin (likes / collections), Bilibili favorites folders, Xiaohongshu (collected / liked), Twitter / X bookmarks |
| **Card contents** | Cover, title, author, duration, capture date, original link — one click returns to the source |
| **On click** | Opens the original video. No media is downloaded, no local storage consumed |
| **Organization** | Manual placement, keyword frames, or AI-driven semantic layout |
| **Data path** | Browser to local Obsidian only; the extension issues no requests to any platform |

Install the plugin, install the browser extension, then open your favorites page and scroll. Detailed steps: [Installation](#installation).

<p align="center">
  <img src="docs/architecture.svg" alt="How it works" width="100%">
</p>

## Real-world results

**Keyword auto-classification** — cards drop directly into their group frames, which expand in height as needed:

<p align="center">
  <img src="docs/preview.png" alt="Keyword auto-grouping" width="100%">
</p>

**Volume** — hundreds of cards across the board, zero overlaps:

<p align="center">
  <img src="docs/preview-2.jpg" alt="Board filled with cards" width="100%">
</p>

**Manual mode stays orderly** — loose cards linked around a topic; placement and connections remain under your control:

<p align="center">
  <img src="docs/preview-3.png" alt="Manual linked layout" width="100%">
</p>

**The same board doubles as a moodboard** — screenshots, articles and app references side by side:

<p align="center">
  <img src="docs/preview-4.png" alt="Moodboard usage" width="100%">
</p>

---

## What problem it solves

You collect a pile of short videos while scrolling, then want to turn them into an inspiration library — but copying links one by one, taking screenshots and pasting them into Obsidian is tedious.

This tool does exactly one thing: **you scroll normally in your browser, and the cards grow onto the board by themselves.**

## How it works

Two components, each handling one half, talking over a local port:

| Component | Runs in | Job |
|---|---|---|
| `browser-extension/` | Your browser (Edge / Chrome) | Reads content **already loaded on the page**, sends it to the plugin |
| `social-favboard/` | Inside Obsidian | Receives data, downloads covers, builds cards, writes to the board |

**Why two components:**

- Browser extensions have no permission to write local files (browser security model)
- The Obsidian plugin has no login state for the platforms; requesting on its own would mean faking identities

So the only clean split is "grab in the browser, write in Obsidian", with `127.0.0.1` loopback in between. Data never leaves your machine.

### Where the data comes from

Two parallel sources, so if one breaks the other still works:

1. **Main-world hook** (primary): the page itself requests its own lists; the extension copies the responses as they arrive. Signatures, cookies and fingerprints all belong to the page itself — the extension sends no extra requests.
2. **DOM scanning** (fallback): finds card elements on the page directly and reads titles and covers.

---

## Installation

### Prerequisites

- Obsidian **desktop** (1.4.0+). The plugin opens a local port through Node's `http` module, so it only runs on a computer. Boards you've already written open fine on mobile — pan, drag, tap a card — you just can't collect there.
- A Chromium-based browser (111+): Edge / Chrome / Brave / Vivaldi, etc.

### Step 1: Install the Obsidian plugin

1. Download this repo (top-right `Code` → `Download ZIP`, or `git clone`)
2. Open your vault folder. On Windows `.obsidian` is a **hidden folder** — typing the path into the address bar works best
3. Copy the whole `social-favboard` folder from the repo into:

   ```
   <your vault>/.obsidian/plugins/social-favboard
   ```

   The final structure should be `.obsidian/plugins/social-favboard/main.js` — **don't nest an extra folder level**.

4. Restart Obsidian → Settings → **Community plugins** → turn off Restricted mode
5. Find **Social Favboard** under Installed plugins and toggle it on
6. A film-strip icon 🎞 appears in the left sidebar

### Step 2: Install the browser extension

1. Copy the `browser-extension` folder to **a permanent location** (e.g. `D:\Tools\social-favboard-extension`). **Don't leave it in Downloads** — clearing the downloads folder breaks the extension.
2. In the browser address bar, enter:
   - Edge: `edge://extensions`
   - Chrome: `chrome://extensions`
3. Turn on **Developer mode**
4. Click **Load unpacked** → select the `browser-extension` folder (**the folder itself, not the files inside**)
5. Click the puzzle-piece icon 🧩 in the toolbar and pin **Social Favboard**

> **Can't find the Developer mode toggle?**
> Recent Edge versions moved it around. The most reliable way:
> On the `edge://extensions` page press **F12** → open the **Console** → paste this and hit Enter:
>
> ```js
> chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode: true})
> ```
>
> If it warns "do not paste", type `allow pasting` first, then paste the code. The page refreshes and the "Load unpacked" button appears.

> **Firefox users**: Firefox doesn't allow permanently installing unsigned extensions — use `about:debugging#/runtime/this-firefox` → "Load Temporary Add-on" and pick `manifest.json` (it disappears when the browser closes). For full steps and how to sign an `.xpi` for permanent install, see the Firefox section in [docs/INSTALL_EN.md](docs/INSTALL_EN.md).

### Step 3: Configure

In Obsidian: Settings → Community plugins → Social Favboard:

| Setting | Notes |
|---|---|
| **Target canvas** | A path **relative to the vault**, e.g. `cards/my-favorites.canvas`. **Never an absolute `C:\...` path**, and don't include the vault name |
| Cover folder | Defaults to `video-covers`, changeable |
| Per-batch limit | Defaults to 30. Extras stay in the queue for next round |
| Topics | Create your own: one name + one color each |

**The `.canvas` file must already exist** — the plugin won't create it for you.

---

## Usage

1. Open a favorites page in the browser:

   | Platform | Where | URL pattern |
   |---|---|---|
   | Douyin | Avatar → **Likes / Collections** | `/user/...` |
   | Twitter / X | Sidebar → **Bookmarks** | `x.com/i/bookmarks` |
   | Bilibili | A **favorites folder** | contains `favlist` |
   | Xiaohongshu | Profile → **Collected** or **Liked** | `/user/profile/...` |

2. **Scroll down normally** — click nothing
3. After a bit, check the board in Obsidian

The first screen is captured too, no need to jiggle the page first. Give it 1–2 seconds after the page opens for the initial scan.

**Home pages, video pages and search pages are not collected** — those videos aren't your favorites.

## What a card looks like

Each card is "cover image + one text node". The text looks roughly like:

```
**Video title**

Author · Douyin · 03:21
Saved 2026-10-31
#food

[▶ Open original](link)
```

- **Saved date**: the day the item was captured (older cards lack this field, so the line is omitted);
- **#topic**: only appears in keyword auto-classification mode;
- Xiaohongshu cards carry an extra search link as fallback — when no token is available, only the search link is given.

## Twitter / X bookmarks: onto the board, or straight to a file

Open `https://x.com/i/bookmarks` (bookmark folders at `/i/bookmarks/<id>` work too) and scroll. Every bookmark you scroll past goes two ways:

1. **Onto the Obsidian board** — a card like any other platform. The cover is the tweet's first image, video thumbnail or link-card image; text-only tweets become a text card. The title is the tweet text (truncated at 140 characters).
2. **Into the extension's local archive, ready to export** — click the extension icon and use the **JSON / CSV / Markdown** buttons under "已存推特书签". This path **does not need Obsidian**.

Each exported record has `id`, `url`, `author`, `handle`, `text` (full text, long posts included), `createdAt`, `savedAt`, `media` and `tags`.

- **Only what you scroll past is captured.** The extension listens to the requests the bookmarks page makes itself and never paginates for you. To export everything, scroll to the bottom.
- Order follows the bookmarks page, most recently bookmarked first.
- The archive keeps up to 50,000 items in the extension's own storage. Uninstalling the extension removes it, so export first.
- If you only export and never run Obsidian, the toolbar icon keeps showing an orange pending count. That queue is for Obsidian and doesn't affect exporting.

## Classification: manual or keyword

The plugin settings have a "Classification mode" — pick one, switch anytime.

**Manual (default)**
Cards are spread on the right side of the board; drag them however you like. Topic, color and position are all yours. In manual mode the plugin never touches anything you've already placed.

**Keyword auto-classification**
Give each category a name, a few keywords (comma-separated) and a group color. New cards then:

1. Match keywords against the title, **rules applied top to bottom**, first hit wins;
2. If no title hit, match again with title + author;
3. No hit at all → goes into the "Other" group;
4. The card is placed into a free slot inside its group frame — the frame grows taller as needed and never covers existing cards.

> Keyword examples: category "Food" with `restaurant, recipe, tasty`; category "Travel" with `vlog, guide`.

Cards already on the board don't jump around when you switch modes. To re-organize the backlog in one go, use **"Organize current canvas now"** in settings (or search the command palette).

Boundaries of the organize action:

- Only moves cards created by this project (the ones with an "Open original" link in the body) — **your own cards and handwritten notes are never touched**;
- Group frame positions are computed by "find a whole empty rectangle": each candidate block is tested against every existing node, so **no card is ever covered, and frames never overlap each other**;
- Running organize repeatedly won't stack duplicate frames — old same-name frames are dismantled before rebuilding.

> Obsidian Canvas natively offers only 6 colors; with more than 6 topics colors repeat and the frame name is what tells them apart.

## Skill: agent-driven classification (optional)

The two methods above are the plugin doing the work — keyword matching, cards dropped into frames, rules you write yourself. **The Skill is a third route: hand the sorting over to an AI agent.**

It's called **social-favboard-Librarian**, and it lives in `social-favboard-Librarian/` at the repo root.

**What it does**

It reads the cards on your draft board (title, author, tags, cover) and groups them by meaning, following a four-level vocabulary you define — **Body / Facet / Line / Point**. Not keyword matching: it understands the content, then decides where it belongs. "Body: Learning" might hold "Facet: Programming" and "Facet: Languages", with the actual videos underneath. The result is laid out as a horizontal tree, so the hierarchy is visible at a glance.

It only touches the **draft board**. A board you've already tidied up is never modified.

**How it relates to the plugin**

It isn't a plugin, and it never runs inside your Obsidian — it's **a set of instructions and scripts for an agent**, running on the agent's side (currently built for CodeArts Agent). The handoff is a single canvas file:

```
agent reads the draft board → groups by Body/Facet → writes organized.canvas
        ↓
plugin watches that file; when it changes, replaces the draft board in one block
(backs up first)
```

In short: **the plugin collects, the Skill thinks.** Without the Skill, manual and keyword classification still work exactly as described. With it, the sorting step needs no hands.

**Installing it**

1. Drop the whole `social-favboard-Librarian/` folder into your agent's skills directory (workspace-level or user-level, either is fine)
2. Start a new session and confirm the agent recognises `social-favboard-Librarian`
3. Fill in two fields in the plugin settings:
   - **Skill output file** — absolute path to the `organized.canvas` the Skill writes (leave empty to disable auto-import)
   - **Auto-replace board with Skill layout** — turn it on, so the plugin imports within ~2 seconds of the file changing
4. Create `分类类型-灵感体系.md` in your vault (or just add bodies/facets from the "Classification types" panel in plugin settings)
5. Tell the agent: **"整理草稿白板"** (organize the draft board)

For step-by-step instructions, how to write bodies and facets, and how to roll back, see `social-favboard-Librarian/使用说明.md` and `安装与使用教程.md`.

## Pausing collection

Click the extension icon — the big green button at the top is the master switch.

While paused:

- It turns red and reads "Resume"
- A gray `OFF` badge appears on the toolbar icon
- **Applies to all tabs immediately** — even the page listeners disconnect
- Anything already captured is sent out first, then collection stops
- Pause survives browser restarts and page reloads

---

## FAQ

**Xiaohongshu card shows "This note cannot be viewed"**
Xiaohongshu now requires note links to carry `xsec_token` (a temporary token the page itself requests); without it you get a 404. The extension grabs this token from API responses **the page has already received** — no extra requests.

- Token captured → the card gets `[▶ Open original]` and opens directly;
- No token → **you never get a guaranteed-404 dead link**. Instead it becomes `[🔍 Search this on Xiaohongshu]`, which finds the note via search results.

Two more things to know: **tokens expire** after a few days, so tokened cards always carry a search-link fallback line; old cards saved before 2025 have no token and can't be repaired offline — just re-collect them.

**What's the number on the toolbar icon**
Orange number = that many items haven't been delivered to Obsidian yet (usually Obsidian is closed or the plugin disabled; it auto-retries once opened). Gray `OFF` = collection paused. Nothing shown = all normal.

**Scrolled a lot but the board stays empty**
Check the icon number first: a number means items were captured but not delivered; no number means the page isn't in the collection whitelist — only Douyin **Likes / Collections**, Bilibili **favorites folders** and Xiaohongshu **Collected / Liked** **list pages** are collected; note detail pages, home pages and search pages are not.

**Extension shows "Not connected"**
Obsidian is closed or the plugin is disabled. Data stays buffered in the browser (up to 5000 items) and auto-delivers when Obsidian opens.

**Nothing on the board, but the queue has data**
Almost certainly the "Target canvas" path is wrong. Use a relative path, not absolute.

**Captured titles are `icon` and every cover is the same avatar**
The extension is running old code. Hit the refresh arrow on `edge://extensions`, **and close and reopen all old tabs**.

**Card positions look messy**
By design. Cards are laid out on a grid to the right of existing content, with gaps left for manual dragging.

**Multiple Bilibili favorites folders**
Only the currently open one is scanned; open each folder in turn.

---

## Limitations

**You only get what you scroll past.** The platform loads one batch per screen; no scroll, no request. That's platform behavior no tool can break through.

**Platform redesigns can break it.** Douyin and Xiaohongshu change their page structures fairly often; the extension may need updates. Bilibili has a stable public interface and holds up better.

**Desktop only — for collecting.** The plugin needs Node's `http` module for the local port, which Obsidian mobile can't run, so new cards are captured on your computer only. Boards already written are unaffected: `.canvas` files and covers are ordinary vault files, so on your phone you can still open the board, drag cards around and tap one to jump back to the video.

**Only 6 topic colors.** Obsidian Canvas natively supports red/orange/yellow/green/cyan/purple; with more topics colors repeat, so every card also carries a `#topic-name` line as backup.

---

## Want more platforms? PRs welcome

> **想支持更多平台（油管 / Twitter-X / Instagram…）？欢迎提交 PR！**

Douyin, Bilibili, Xiaohongshu and Twitter / X bookmarks are supported right now. If you'd like YouTube, Instagram or others, don't ask for permission — fork the repo, add it and open a pull request.

The integration points are concentrated in `browser-extension/content.js`:

1. Platform detection: the `PLAT` map (by domain);
2. Page whitelist: only allow the platform's **favorites/likes list pages**;
3. API response parsing (primary) + DOM scan selectors (fallback);
4. Link generation (that platform's original-post URL format).

The Obsidian plugin barely needs changes — it doesn't care where content came from.

**The three iron rules apply to every new platform**: listen only to the page's own requests, send no extra requests, never touch login states. PRs violating these will be rejected outright. Run `npm test` before submitting, and see [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Scope and caveats

**This is an unofficial tool, not affiliated with Douyin, Bilibili or Xiaohongshu.**

How it works, point by point:

- **It only touches your own data**: it reads the likes and favorites on your own account, nothing from other people, and republishes nothing
- **Every request is issued by your browser**: the extension sends no platform-facing requests of its own — no forging, no replaying, no reverse-engineered signatures
- **It never touches your account**: no reading, storing or transmitting of your login state; no simulated clicks, no automatic paging, no bypassing verification
- **Everything stays local**: data moves only between your browser and Obsidian on your own machine, never through a third-party server
- **Personal use, non-commercial**

The architecture deliberately avoids these practices:

| High-risk practice | This project |
|---|---|
| Reverse-engineering signatures to call APIs directly | None |
| Looping pagination for bulk pulling | None |
| Emulators / multi-account / shared fingerprints | None |
| Auto-solving CAPTCHAs | None |
| High-frequency API hammering | None — covers download serially, 70ms apart |

All requests are issued by your real browser; the extension sends no platform-facing requests of its own.

Platform terms can change at any time — whether to use this, and at what scale, is your own call. The project is provided "as is" under the MIT license, without warranty of any kind.

---

## Repository layout

```
.
├── social-favboard/       # Obsidian plugin (copy to .obsidian/plugins/social-favboard)
│   ├── manifest.json
│   ├── main.js
│   └── styles.css
├── browser-extension/     # Browser extension (MV3)
│   ├── manifest.json
│   ├── inject.js          # Main-world hook, injected at document_start
│   ├── content.js         # Data collection, DOM scanning, pause switch
│   ├── background.js      # Buffering, forwarding to the local port
│   ├── popup.html
│   └── popup.js
├── social-favboard-Librarian/   # Skill: agent-driven classification (optional, see above)
│   ├── SKILL.md
│   ├── references/
│   ├── scripts/
│   ├── 使用说明.md
│   └── 安装与使用教程.md
├── test/
│   └── e2e.test.js        # Automated test suite (203 checks)
├── docs/
│   ├── architecture.svg
│   ├── preview*.png / .jpg     # Real board screenshots
│   ├── social-preview*.png     # Share cards (landscape / square)
│   ├── INSTALL_EN.md      # Step-by-step installation guide (English)
│   └── USAGE_EN.md        # Usage guide (English)
├── LICENSE
└── package.json
```

## Development

No build step, no third-party dependencies — edit, save, done.

```bash
npm test        # run the test suite (Node built-in vm simulates the browser & Obsidian)
```

Coverage: port communication, token validation, CORS preflight, response parsing for three platforms, canvas node format and layout, path sanitizing, junk filtering, batch limits, pause switch.

**After changing code:**

- Plugin → copy `main.js` to the vault's plugin folder, toggle the plugin off and on in Obsidian
- Extension → hit the refresh arrow on `edge://extensions`, **and close old tabs**

## License

[MIT](LICENSE)
