// Lets tests import the SDK's TypeScript sources directly: Node strips the
// types, and this resolves extensionless relative imports the way Metro does.
import {registerHooks} from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && !/\.[cm]?[jt]sx?$/.test(specifier) && /\.ts(\?|$)/.test(context.parentURL ?? '')) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});
