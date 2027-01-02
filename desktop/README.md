# Desktop shell (Electron)

Native window for the Hamid trader dashboard. The Express engine runs locally inside the app so feeds keep refreshing without a browser tab.

## Dev

```bash
npm install
npm run desktop
```

## Build installers

```bash
npm run desktop:build
```

Artifacts land in `dist/`:

| Platform | Artifact |
|----------|----------|
| Linux | AppImage + `.deb` |
| Windows | NSIS installer (`.exe`) |
| macOS | DMG (build on macOS) |

Cross-build from Linux can produce Windows installers; macOS codesigned DMGs need a Mac host.
