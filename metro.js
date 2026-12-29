/* global module, process */
// Builds the app with React's profiling renderer, so a release build records
// component times. Only when SEISMO_PROFILE=1, so ordinary builds are untouched.
//   module.exports = withSeismoProfiling(getDefaultConfig(__dirname));
const RENDERER = /(^|\/)(ReactFabric|ReactNativeRenderer)-prod$/;

function withSeismoProfiling(config, {enabled = process.env.SEISMO_PROFILE === '1'} = {}) {
  if (!enabled) return config;
  const own = config.resolver?.resolveRequest;
  return {
    ...config,
    resolver: {
      ...config.resolver,
      resolveRequest(context, moduleName, platform) {
        const name = RENDERER.test(moduleName) ? moduleName.replace(/-prod$/, '-profiling') : moduleName;
        return (own ?? context.resolveRequest)(context, name, platform);
      },
    },
  };
}

module.exports = {withSeismoProfiling};
