# hyppot-browser

`hyppot-browser` is the JavaScript and TypeScript SDK that shows each visitor their variant of a Hyppot experiment or feature toggle and tracks what they do next.

## Installation

```bash
npm install hyppot-browser
```

The package ships ES module, CommonJS and UMD builds with TypeScript types. It goes into your own bundle, like any other dependency.

## Example

Let's say the admin panel has an experiment `button-color-test` with a string variable `button-color` and the conversion type `button-click` (the same setup as in [Create your first experiment](https://hyppot.com/docs/getting-started/first-experiment/)):

```js
import { configureHyppot } from 'hyppot-browser';

const { resolver, tracker } = configureHyppot((config) => {
  config.baseUrl = 'https://hyppot.example.com'; // where your Hyppot server runs
  config.environment = 'staging'; // optional; without it Hyppot uses the default environment
});

const userId = 'user-123';
await resolver.initialize(userId);

const button = document.querySelector('.cta-button');
const experiment = resolver.resolveExperiment('button-color-test');
button.style.backgroundColor = experiment?.getVariableValue('button-color') ?? 'blue';

button.addEventListener('click', () => {
  tracker.trackConversion({
    conversionType: { type: 'button-click' },
    user: userId,
    eventDate: new Date(),
    metrics: [],
  });
});
```

`initialize` downloads the user's variants once and keeps them in `sessionStorage`, so `resolveExperiment` reads them without waiting for the network. `resolveExperiment` also records the impression for you (`autoTrackImpressions` is on by default). `resolveExperiment` returns `null` when the experiment is not active or the user is outside its audience, so the `?? 'blue'` fallback is what such a user sees.

What's also worth noting:

- if your site and Hyppot are on different domains, allow your site's host under **Configuration → CORS Policy** in the admin panel,
- events wait in `localStorage` until Hyppot accepts them, so a conversion tracked right before the user leaves the page is retried on the next visit,
- the browser SDK sees only feature toggles with the "Backend only" option switched off.

## Documentation

- Browser SDK (configuration, targeting attributes, feature toggles, the event queue): https://hyppot.com/docs/integration/javascript-sdk
- Getting started: https://hyppot.com/docs/

## The Hyppot server

The SDK needs a Hyppot server, which is a separate product with its own license. Starter is free for companies with less than $500k yearly revenue: https://hyppot.com/#pricing

## License

[Apache-2.0](./LICENSE)

Copyright © Hyppot 2026
