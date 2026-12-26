# Third-party notices

This repository contains code, drawings and a font made by others. They belong
to their owners and stay under their own terms; the terms of Movie Nest in
[`LICENSE`](LICENSE) do not apply to them. This list may not be complete, and
no rights are claimed to third-party material that is missing from it.

The packages named in `package.json` are installed from the npm registry and
are not part of this repository. Each brings its own licence.

## Code

### shadcn/ui

- Source: <https://ui.shadcn.com>, <https://github.com/shadcn-ui/ui>
- Licence: MIT
- Where: `alert-dialog`, `button`, `command`, `dialog`, `dropdown-menu`,
  `input`, `popover`, `select`, `separator`, `toast`, `toaster` and `tooltip`
  in `components/ui/`; `hooks/use-toast.ts`; the function `cn` in
  `lib/utils.ts`; the theme variables in `app/globals.css` and their names in
  `styles/theme.css`.
- Changes: adapted to this application - styles, sizes, behaviour; `toaster`
  the most. The other files in `components/ui/` are not from shadcn/ui.

```text
MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Tailwind CSS

- Source: <https://tailwindcss.com>, <https://github.com/tailwindlabs/tailwindcss>
- Licence: MIT
- Where: the colour palette and the sizes of version 3 in `styles/theme.css`.
- Changes: written as theme variables of version 4.

```text
MIT License

Copyright (c) Tailwind Labs, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Drawings

The logos of operating systems and browsers in `components/device-icons.tsx`.
They were converted from SVG to JSX; no path, colour or gradient was changed.

### Safari - devicon

- Source: <https://github.com/devicons/devicon>, taken from the package
  `@iconify-json/devicon` 1.2.85
- Licence: MIT

```text
The MIT License (MIT)

Copyright (c) 2015 konpa

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### Windows, Android, Linux, Chrome, Firefox, Edge - SVG Logos

- Source: <https://github.com/gilbarbara/logos> by Gil Barbara, taken from the
  package `@iconify-json/logos` 1.2.21
- Licence: [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)

Two of the pictures have an author of their own who asks to be named:

- **The Android robot.** The Android robot is reproduced or modified from work
  created and shared by Google and used according to terms described in the
  [Creative Commons 3.0 Attribution License](https://creativecommons.org/licenses/by/3.0/).
  Google gives these terms in its
  [brand guidelines](https://developer.android.com/distribute/marketing-tools/brand-guidelines).
- **Tux, the Linux penguin,** was created by Larry Ewing (lewing@isc.tamu.edu)
  with The GIMP. It is free to use as long as he is named as the original
  artist
  ([the notice in the Linux kernel](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/plain/Documentation/images/COPYING-logo)).

### Apple - Simple Icons

- Source: <https://simpleicons.org>, version 12.4.0
- Licence: [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)

## Font

### Raleway

- Copyright 2010 The Raleway Project Authors (impallari@gmail.com), with
  Reserved Font Name "Raleway"
- Source: <https://fonts.google.com/specimen/Raleway>, version 37, the Latin
  subset
- Licence: SIL Open Font License 1.1, the full text is beside the font:
  [`styles/fonts/Raleway-OFL.txt`](styles/fonts/Raleway-OFL.txt)
- Where: `styles/fonts/raleway-v37-latin.woff2`

## Data and pictures from TMDB

This product uses TMDB and the TMDB APIs but is not endorsed, certified, or
otherwise approved by TMDB.

- `public/tmdb-logo.svg` is one of the
  [approved logos](https://www.themoviedb.org/about/logos-attribution) of TMDB
  and is not changed.
- The screenshots in `docs/screenshots/` and the pictures of the app's interface
  in `components/landing/pictures/` and `components/guide/pictures/` show facts
  that came through TMDB, among others titles, names, dates, genres, ratings and
  amounts. The descriptions and the biographies in them did not: those texts were
  written for Movie Nest.
- They hold no poster, still or portrait. The screenshots have drawings in their
  place, made for Movie Nest. The pictures of the interface are transparent there:
  the home page and the User Guide lay the images of TMDB under them, which the
  browser loads from TMDB's own server.

## Trademarks

The names and logos of products and companies - those above, and the Google
logo on the sign-in button - are trademarks of their owners. They are used only
to name the product or the service. No connection with the owners or approval by
them is implied.

The licences of the icon collections (CC0 1.0, MIT) cover the drawings. They
give no additional rights to the trademarks that the drawings show.
