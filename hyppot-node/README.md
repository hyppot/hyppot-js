# hyppot-node

`hyppot-node` is the Hyppot SDK for Node.js backends: it downloads the experiment and feature toggle definitions and resolves variants in your process.

## Installation

```bash
npm install hyppot-node
```

Node.js 18 or newer. The package has no runtime dependencies and ships ES module and CommonJS builds with TypeScript types.

## Example

The same experiment as in [Create your first experiment](https://hyppot.com/docs/getting-started/first-experiment/): `button-color-test` with a string variable `button-color` and the conversion type `button-click`. Generate an API key in the admin panel (**Configuration → API Keys**) and keep it on the server:

```ts
import { createHyppot } from 'hyppot-node';

const hyppot = createHyppot({
  baseUrl: 'https://hyppot.example.com',
  apiKey: process.env.HYPPOT_API_KEY!,
});

const userId = 'user-123';
const experiment = await hyppot.resolveExperiment('button-color-test', userId);
const buttonColor = experiment?.getVariableValue('button-color') ?? 'blue';

if (experiment) {
  await hyppot.trackImpression({ experiment: 'button-color-test', variant: experiment.variant, user: userId });
}

// later, when the user clicks the button
await hyppot.trackConversion({ conversionType: 'button-click', user: userId });
```

`createHyppot` starts downloading the definitions right away, so the first resolve does not wait for them (a resolve made before the download finishes waits for that same download). After that every resolve runs in memory. Once `cacheLifetime` (5 minutes by default) has passed, the next resolve still answers from memory and starts one download in the background. If Hyppot is down, the SDK keeps the last definitions it got. Unlike the browser SDK, `hyppot-node` does not track impressions by itself, so call `trackImpression` where the user actually sees the variant.

What's also worth noting:

- keep `hyppot-node` at the same version as the server: a condition operator the SDK does not know counts as not matched,
- `resolveFeatureToggle` always returns `On` or `Off`, and throws a `HyppotError` for a toggle that does not exist,
- edge runtimes without Node.js compatibility are not supported, because the SDK needs `node:crypto` and a process that lives long enough to keep its cache.

## Documentation

- Node.js SDK (targeting attributes, feature toggles, user aliasing, statistics, webhooks): https://hyppot.com/docs/integration/node-sdk
- Getting started: https://hyppot.com/docs/

## The Hyppot server

The SDK needs a Hyppot server, which is a separate product with its own license. Starter is free for companies with less than $500k yearly revenue: https://hyppot.com/#pricing

## License

[Apache-2.0](./LICENSE)

Copyright © Hyppot 2026
