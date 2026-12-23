// Compiles against the built declarations the way a Node.js ES module project does (moduleResolution nodenext).
import { configureHyppot, type IResolvedVariant } from 'hyppot-browser';

const { resolver, tracker } = configureHyppot((config) => {
  config.baseUrl = 'https://hyppot.example.com';
});
export const variant: IResolvedVariant | null = resolver.resolveExperiment('experiment');

// @ts-expect-error a resolve needs an experiment ID; unused (an error) when the declarations do not resolve to types
resolver.resolveExperiment();

// A conversion names only its type: the conversion type settings (requiresApiKey) are not part of the event.
tracker.trackConversion({ conversionType: { type: 'add-to-cart' }, user: 'user', eventDate: new Date(), metrics: [] });
