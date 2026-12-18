// Nest 12 is ESM-only but @nestjs/throttler 6 is CJS. Jest rejects require(esm) while the test's
// own ESM graph is still evaluating, so load the CJS package once, up front, outside that graph.
require('@nestjs/throttler');
