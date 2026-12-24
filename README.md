# Daily Dingus

Your hub of misinformation. Pick a made-up name, post something, and don't believe anything you read.

**Try it: [dailydingus.web.app](https://dailydingus.web.app)**

**See what's new: [the updates page](https://nisith-akain.github.io/daily-dingus/)**

![The Daily Dingus home page, with a post about cheese](screenshot.png)

## What it does

- Post text and pictures under an alias, with no email or password
- React with 🧀 Moldy (false), 🥛 Aged well (true) or 🤨 Sus
- Tag a post "100% real", "Source: trust me bro" or "Definitely fake"
- Make your own channels, and pick which ones go in your top menu
- Start a forum with a longer topic and up to 3 pictures. Each one has its own page, where people comment and add posts
- Like or dislike posts, and search the whole site from Explore
- Post joke ads that everyone else has to look at
- Vote things out. There's no moderator: 3 to 5 votes removes something, depending on how busy it is
- New posts and comments show up without refreshing

## How it works

It's plain HTML, CSS and JavaScript, with no framework and no build step. Posts live in Firebase, and the whole site runs on the free plan.

- **Pictures are shrunk in your browser** before they upload, usually to well under 130 KB.
- **Pictures are checked in your browser too.** A small image model runs in the background and blocks explicit ones, so nothing is sent to another company to look at.
- **It tidies up after itself.** When space runs low, the oldest pictures are cleared first.

| File | What's in it |
|---|---|
| `public/index.html` | The page and its pop-ups |
| `public/style.css` | The brown paper look |
| `public/app.js` | Everything that moves |
| `public/clean.js` | The slur filter, without the real word list |
| `public/config.js` | Where your own Firebase settings go |
| `public/vendor/nsfw-1/` | The picture check, made by others (see `LICENSES.txt`) |

## Posting an update

Add a file to the `updates` folder and commit it. The updates page reads that folder every time someone opens it, so it shows up within a few minutes, newest first.

- Use `.md` for headings, lists and links, `.txt` for plain writing, or no ending at all.
- Start the name with the date, either way round: `2026-12-24-new-cheese.md` or `24-12-2026-new-cheese.md`.
- A first line like `# New cheese` becomes the title. Otherwise the title comes from the file name.

## What isn't here

This is the front end only. The backend, the real project settings and the slur list are left out, so a copy won't run until you connect your own Firebase project and write your own rules.
