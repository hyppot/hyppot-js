// Compiles against the built declarations the way a Node.js ES module project does (moduleResolution nodenext).
import { createHyppot, type ResolvedVariant } from 'hyppot-node';

const hyppot = createHyppot({ baseUrl: 'https://hyppot.example.com', apiKey: 'key' });
export const variant: ResolvedVariant | undefined = await hyppot.resolveExperiment('experiment', 'user');

// @ts-expect-error a resolve needs a user ID; unused (an error) when the declarations do not resolve to types
await hyppot.resolveExperiment('experiment');
