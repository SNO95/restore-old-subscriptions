# Restore old Subscriptions page

A small browser extension that replaces YouTube's "Latest" and "Most relevant" subscriptions layout with **one list of videos from the channels you subscribe to, sorted by upload time, newest first**.

> Not affiliated with or endorsed by YouTube or Google.

## Features

- One flat list, newest first. No "Most relevant" section, no "Show more" fiddling.
- Duplicates and Shorts are left out.
- Loads more videos automatically as you scroll, with **Show more** / **Show less** buttons at the bottom.
- Settings menu (⚙ Settings): card size, grid or list layout, videos per page, debug panel.
- Your settings are remembered.
- Works with YouTube's normal page navigation, and clicking a video opens it as usual.
- No accounts, no tracking, no data leaves your browser.

## Install

There is no build step. You load the folder as it is.

### Chrome, Edge, Brave

1. Download this repository (green **Code** button, then **Download ZIP**) and unzip it.
2. Open `chrome://extensions` (or `edge://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose the folder that contains `manifest.json`.
5. Open <https://www.youtube.com/feed/subscriptions>.

### Firefox

1. Download and unzip the repository.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on** and pick `manifest.json`.

Firefox removes temporary add-ons when it restarts, so you will need to load it again after a restart.

## How it works

On `youtube.com/feed/subscriptions` the extension reads the videos YouTube has already put on the page, removes duplicates and Shorts, and works out each upload time from the "12 hr ago" style label. It shows the result in its own pane on top of the page. It does not change YouTube's own page elements. To load more videos it scrolls the page underneath, the same way YouTube's own infinite scroll does.

Because YouTube only gives rounded ages ("1 day ago"), videos in the same bucket keep YouTube's own order relative to each other.

## Settings

Open **⚙ Settings** in the header:

| Setting | What it does |
| --- | --- |
| Card size | Slider from 200 to 520 px. In list view it scales the thumbnail. |
| Layout | Grid or list. |
| Videos per page | How many videos "Show more" adds at a time (24, 48, 96 or 200). |
| Debug panel | Shows what the extension found on the page. |
| Reset to defaults | Back to 300 px, grid, 48 per page. |

## Troubleshooting

YouTube changes its page markup from time to time, which can break this kind of extension. If the list is empty or wrong:

1. Open **⚙ Settings** and turn on **Debug panel**.
2. Look at the numbers: how many items were found on the page, how many ended up in the list, and how many were skipped. Any video whose age could not be read is printed with its raw text.
3. Click **Copy DOM sample** and paste it into a new issue on this repository. That is usually enough to fix the selectors.

Console messages are prefixed with `[chrono]`. You can turn the debug panel on permanently from the settings, or by adding `?chronoDebug` to the page address.

### Other languages

Age labels are understood in English and Hungarian. To add your language, add the words for seconds, minutes, hours, days, weeks, months and years to the `UNITS` list at the top of `content.js`.

## Privacy

- The extension collects nothing and has no server.
- It only runs on `https://www.youtube.com/*`.
- It stores your settings (card size, layout, page size, debug on or off) in the page's local storage.
- Thumbnails in the list are loaded from `i.ytimg.com`, YouTube's own image server, just like YouTube does.

## Known limitations

- Ages are rounded by YouTube, so ordering inside the same "x hours ago" bucket is approximate.
- Videos that have no age label (for example upcoming premieres) are skipped. Live streams are shown at the top as "Live now".
- Extensions that hide YouTube's subscriptions feed itself will also hide what this extension reads.

## Contributing

Issues and pull requests are welcome. The whole extension is two files, `manifest.json` and `content.js`, with no dependencies.

## License

## Credits

Written with the help of Claude (Anthropic).

[MIT](LICENSE). Do what you like with it.
