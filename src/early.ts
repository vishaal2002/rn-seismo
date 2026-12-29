// Import before React Native loads its renderer, in a build made for recording:
//   import 'rn-seismo/early';
// React reports commits only to a DevTools hook that exists when the renderer
// loads, and release builds have none. Patching the network here also covers
// code that keeps its own reference to `fetch`.
import {instrumentNetwork} from './network';

const target = globalThis as {__REACT_DEVTOOLS_GLOBAL_HOOK__?: object};
target.__REACT_DEVTOOLS_GLOBAL_HOOK__ ??= {
  supportsFiber: true,
  renderers: new Map(),
  inject: () => 1,
  onCommitFiberRoot() {},
  onCommitFiberUnmount() {},
  onPostCommitFiberRoot() {},
};

instrumentNetwork();
