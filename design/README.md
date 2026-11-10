# Design sources

The site's images, made from these files:

| Source                   | Output                                        |
| ------------------------ | --------------------------------------------- |
| `src/views/favicon.svg`  | used as is (the browser tab icon)             |
| `apple-touch-icon.html`  | `src/views/apple-touch-icon.png` (180×180)    |
| `og-image.html`          | `src/views/og-image.png` (1200×630, link previews) |

To regenerate the PNGs after changing the favicon or these pages (macOS, with Chrome):

```bash
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
"$CHROME" --headless=new --hide-scrollbars --allow-file-access-from-files \
  --window-size=180,180 --screenshot=src/views/apple-touch-icon.png "file://$PWD/design/apple-touch-icon.html"
"$CHROME" --headless=new --hide-scrollbars --allow-file-access-from-files \
  --window-size=1200,630 --screenshot=src/views/og-image.png "file://$PWD/design/og-image.html"
```
