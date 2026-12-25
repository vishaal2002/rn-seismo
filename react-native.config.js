/* global module */
// Autolinking for the optional native frame and memory probe.
module.exports = {
  dependency: {
    platforms: {
      android: {
        sourceDir: './android',
        packageImportPath: 'import dev.rnspa.probe.RNSPAProbePackage;',
        packageInstance: 'new RNSPAProbePackage()',
      },
      ios: {},
    },
  },
};
