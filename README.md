# hyppot-js

This repository holds the JavaScript and TypeScript SDKs that connect browser and Node.js code to a Hyppot server for A/B tests and feature toggles.

## Packages

| Package | Runs in | What it does |
|---|---|---|
| [`hyppot-browser`](./hyppot-browser) | Browser | Loads the variants of the current user from Hyppot and sends impressions and conversions. |
| [`hyppot-node`](./hyppot-node) | Node.js 18+ | Downloads the experiment and toggle definitions and resolves variants in your process, with no network call per resolve. |

`hyppot-types` (`@hyppot/types`) holds the DTO types the two SDKs share. It is private and never published: the build copies its declarations into each package's `dist/types`, so TypeScript users need nothing else.

## Installation

```bash
npm install hyppot-browser   # frontend
npm install hyppot-node      # backend
```

Usage examples are in the README of each package.

## Development

You need Node.js 18 or newer.

```bash
npm install
npm run build   # hyppot-types, then hyppot-browser, then hyppot-node
npm test
```

`npm run dev` rebuilds `hyppot-browser` on every change.

## Documentation

- Getting started: https://hyppot.com/docs/
- Browser SDK: https://hyppot.com/docs/integration/javascript-sdk
- Node.js SDK: https://hyppot.com/docs/integration/node-sdk

## The Hyppot server

The SDKs need a Hyppot server, which is a separate product with its own license. It runs as a Docker container or inside an ASP.NET Core app. Starter is free for companies with less than $500k yearly revenue: https://hyppot.com/#pricing

## License

The SDKs in this repository are licensed under [Apache-2.0](./LICENSE).

Copyright © Hyppot 2026
