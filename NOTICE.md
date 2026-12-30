# Attribution

Pointer uses [OpenCodex](https://opencodex.me/) as its model proxy engine.
OpenCodex is developed by the OpenCodex contributors and distributed under the
MIT License. Pointer's pinned dependency is `@bitkyc08/opencodex` 2.100.38;
its complete license is retained in `third-party/opencodex-LICENSE.txt` and in
the distributed dependency. Pointer's product, identity, groups and application
integration are maintained separately from that engine.

Pointer-owned source is distributed under the MIT License in `LICENSE`.
Third-party dependencies and assets retain their own licenses. In particular:

- Brand icons: see `apps/web/public/icons/brands/NOTICE.txt`.
- IBM Plex fonts: Copyright © 2017 IBM Corp., SIL Open Font License 1.1;
  see `apps/web/public/fonts/plex-sans-LICENSE.txt` and
  `apps/web/public/fonts/plex-mono-LICENSE.txt`.
- Interface icons: outline icons drawn from [Lucide](https://lucide.dev/),
  Copyright © Lucide Contributors (portions © Cole Bemis, as part of Feather),
  ISC License; see `third-party/lucide-LICENSE.txt`.

Which models make embeddings, pictures, speech or video, re-rank or decide is
read at run time from [models.dev](https://models.dev/), Copyright © models.dev
contributors, MIT License.

The YouEye standalone package and the server artifact include the
[Bun](https://bun.com/) 1.5.0 runtime as `bun`. Bun is distributed under the MIT
License and links libraries with licenses of their own, JavaScriptCore (LGPL-2)
among them; its complete license file, with where to get those sources and how
to relink, is `third-party/bun-LICENSE.md`.

Provider names and marks identify compatible services; they do not imply endorsement.

In the YouEye standalone package, the font licenses are also retained at
`ui/fonts/plex-sans-LICENSE.txt` and `ui/fonts/plex-mono-LICENSE.txt`.
The brand notice is retained under `ui/icons/brands-<content-hash>/NOTICE.txt`.
