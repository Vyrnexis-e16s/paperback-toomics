# Toomics

Paperback source for the English catalog on [global.toomics.com](https://global.toomics.com).

It lists series, opens a title, and loads the chapters the site serves without coins. Episodes that ask for coins stay on the site. If a browser check appears, use the cloud button in Discover and continue from there.

Paperback 0.9 (208 or 209) is required. The project builds with `@paperback/toolchain` 1.0.0-alpha.92.

## Add it in Paperback

On the phone or tablet, open Paperback and go to **Settings → Extensions → + → Source Repository**. Paste this link:

```
https://vyrnexis-e16s.github.io/paperback-toomics/0.9/stable/
```

Confirm, then install **Toomics**. Use that address, not the `github.com` page.

```bash
npm ci
npm run bundle
npm run serve
```

Open the address printed by `serve` on the phone or tablet, then add the repository to Paperback.
